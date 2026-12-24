// Real clipboard reads. Run on the private desktop, once per backend:
//   tests/ui/headless-desktop.sh node --test tests/ui/terminal-clipboard.test.mjs
//   GDK_BACKEND=x11 tests/ui/headless-desktop.sh node --test tests/ui/terminal-clipboard.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { launch, openLab } from "./lib/harness.mjs";

const skip = process.env.CRAIDD_HEADLESS_DESKTOP === "1" ? false : "needs tests/ui/headless-desktop.sh";

async function selections(t) {
  const helper = spawn("python3", [fileURLToPath(new URL("./lib/selections.py", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => helper.kill());
  const lines = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  const ok = async () => assert.equal((await lines.next()).value, "ok", "selection helper");
  await ok();
  return async values => {
    helper.stdin.write(JSON.stringify(values) + "\n");
    await ok();
    await new Promise(done => setTimeout(done, 200)); // Mutter passes the change on to Wayland clients.
  };
}

async function terminal(t, name) {
  const app = await launch(name, { environment: { SHELL: "/bin/sh", PS1: "$ " } });
  t.after(() => app.close());
  const w = app.wd;
  await openLab(app, "mt-lab");
  // The real alert is a native window that WebDriver cannot see or close.
  await w.execute(`window.alerts=[];window.alert=text=>window.alerts.push(text);window.prompt=()=>{window.alerts.push("prompt");return null};
    [...document.querySelectorAll("button")].find(b=>b.innerText==="Terminal").click()`);
  const screen = () => w.execute('return document.querySelector(".xterm-rows")?.innerText.replaceAll("\\u00a0"," ") ?? ""');
  const wait = re => app.waitFor(String(re), async () => { const value = await screen(); return { done: re.test(value), value }; }, 8000, 100);
  const alerts = count => app.waitFor(`${count} alerts`, async () => {
    const value = await w.execute("return window.alerts");
    return { done: value.length >= count, value };
  }, 8000, 100);
  const answer = label => app.waitFor(`${label} in the question`, async () => ({
    done: await w.execute('const b=[...document.querySelectorAll("dialog.confirm-action button")].find(b=>b.textContent===arguments[0]);b?.click();return !!b', [label]),
  }), 8000, 100);
  await wait(/\$\s*$/);
  return { app, w, screen, wait, alerts, answer };
}

test("Ctrl+Shift+V pastes the clipboard", { timeout: 90000, skip }, async t => {
  const select = await selections(t);
  const { w, screen, wait, alerts, answer } = await terminal(t, "terminal-clipboard");
  const paste = () => w.keys(["\uE009", "\uE008", "v"]);

  await select({ clipboard: "echo clip-$((40+2))", primary: "wrong" });
  await paste();
  await wait(/echo clip-\$\(\(40\+2\)\)/);
  await w.keys("\uE007");
  await wait(/clip-42/);

  await select({ clipboard: "echo one-$((1+1))\necho two-$((2+2))\n" });
  await paste();
  await answer("Cancel");
  await w.keys(..."echo kept", "\uE007");
  await wait(/kept\s*\n/);
  assert.doesNotMatch(await screen(), /one-/, "Cancel sends nothing");
  await paste();
  await answer("Paste");
  await wait(/echo two-/);
  await w.keys("\uE007"); // A shell with bracketed paste holds the lines until Enter.
  await wait(/one-2[\s\S]*two-4/);

  assert.deepEqual(await w.execute("return window.alerts"), []);
  await select({ clipboard: null });
  await paste();
  assert.match((await alerts(1))[0], /Nothing to paste/);
});
