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

test("middle click pastes the PRIMARY selection", { timeout: 90000, skip }, async t => {
  const select = await selections(t);
  const { app, w, screen, wait, answer } = await terminal(t, "terminal-primary");
  // Window positions are unknown on Wayland, so steer by what the page reports.
  await w.execute('window.addEventListener("mousemove",e=>{window.pointer=[e.clientX,e.clientY]},true)');
  const goal = await w.centreOf('//*[contains(@class,"xterm-screen")]');
  await select({ move: [-5000, -5000] });
  await select({ move: [640, 400] });
  await app.waitFor("pointer over the terminal", async () => {
    const at = await w.execute("return window.pointer ?? null");
    const delta = at ? [goal.x - at[0], goal.y - at[1]] : [5, 5];
    const done = !!at && Math.hypot(...delta) < 8;
    if (!done) await select({ move: delta });
    return { done, value: at };
  }, 8000, 50);
  const middleClick = () => select({ middle: true });
  const settle = () => new Promise(done => setTimeout(done, 700));

  await select({ clipboard: "clip1", primary: "#PRIM1" });
  await middleClick();
  if (process.env.GDK_BACKEND !== "x11" && process.env.CRAIDD_PRIMARY_PASTE === "false") {
    await settle();
    assert.doesNotMatch(await screen(), /PRIM1|clip1/, "the desktop has middle-click paste turned off");
    return;
  }
  await wait(/#PRIM1/);
  await settle();
  assert.equal((await screen()).match(/PRIM1/g).length, 1, "pasted once");
  assert.doesNotMatch(await screen(), /clip1/);
  await w.keys("\uE007");

  await select({ primary: "echo one-$((1+1))\necho two-$((2+2))\n" });
  await middleClick();
  await answer("Cancel");
  await settle();
  assert.doesNotMatch(await screen(), /one-/, "Cancel sends nothing");
  await middleClick();
  await answer("Paste");
  await wait(/echo two-/);
  await w.keys("\uE007");
  await wait(/one-2[\s\S]*two-4/);

  // A program that tracks the mouse receives the click instead of a paste.
  // Bash by name: /bin/sh is dash on Debian, Ubuntu and Mint, and its read has no -s or -d.
  // Mode 1006, as Vim asks for: the release ends in "m". got-6 is never part of the typed line.
  await select({ primary: "#PRIM2" });
  await w.keys(..."printf '\\033[?1000;1006h'; bash -c 'read -rsd m _'; printf '\\033[?1000;1006l'; echo got-$((3+3))", "\uE007");
  await settle();
  await middleClick();
  await wait(/got-6/);
  await settle();
  assert.doesNotMatch(await screen(), /PRIM2/);
  await select({ primary: null });
  await middleClick();
  await settle();
  assert.deepEqual(await w.execute("return window.alerts"), [], "an empty selection is silent");
});
