// Confirmations must hold the action, and project menus must act on the project clicked.
import test from "node:test";
import assert from "node:assert/strict";
import { launch, openLab } from "./lib/harness.mjs";

test("terminal confirmations hold, and project actions hit the clicked project", { timeout: 90000 }, async t => {
  const app = await launch("confirmations", { environment: { SHELL: "/bin/sh" } });
  t.after(() => app.close());
  const w = app.wd;
  await openLab(app, "mt-lab");
  const click = (label, scope = "document") => w.execute(`const b=[...${scope}.querySelectorAll("button")].find(b=>b.textContent.trim().startsWith(arguments[0])); b?.click(); return !!b`, [label]);
  const answer = label => click(label, 'document.querySelector("dialog.confirm-action")');
  const asked = () => w.execute('return document.querySelector("dialog.confirm-action[open]")?.innerText ?? ""');
  const until = (label, probe) => app.waitFor(label, async () => { const value = await probe(); return { done: !!value, value }; }, 8000);
  const screen = () => w.execute('return [...document.querySelectorAll(".xterm-rows")].filter(e=>e.clientWidth).map(e=>e.innerText).join("").replaceAll("\\u00a0"," ")');
  const paste = text => w.execute(`const d=new DataTransfer(); d.setData("text/plain",arguments[0]);
    [...document.querySelectorAll(".xterm textarea")].at(-1).dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:d}))`, [text]);
  const tabs = () => w.execute('return document.querySelectorAll(".term-tab").length');

  await click("Terminal");
  await until("shell ready", async () => /[$#]\s*$/.test(await screen()));
  const lines = "echo first$((40+1))\necho second$((40+2))\n";
  await paste(lines);
  await until("paste asks", async () => /Paste multiple lines/.test(await asked()));
  await app.screenshot("paste-question");
  await new Promise(r => setTimeout(r, 400));
  assert.doesNotMatch(await screen(), /first/, "nothing is pasted while the question is open");
  await w.keys("\uE007"); // Enter means Cancel
  await until("question closed", async () => !(await asked()));
  await new Promise(r => setTimeout(r, 400));
  assert.doesNotMatch(await screen(), /first/, "Cancel pastes nothing");
  await paste(lines);
  await until("asks again", asked);
  await answer("Paste");
  await until("pasted once allowed", async () => /echo second/.test(await screen()));
  await w.keys("\uE007"); // dash has already run the lines; Bash (sh on Arch) holds a bracketed paste until Enter
  await until("runs once allowed", async () => /second42/.test(await screen()));

  const closeTab = () => w.execute('document.querySelector(".term-tab.selected .term-close").click()');
  await closeTab();
  await until("closing asks", async () => /Close this terminal/.test(await asked()));
  await w.keys("\uE00C"); // Escape
  await until("question closed", async () => !(await asked()));
  assert.equal(await tabs(), 1, "Escape keeps the terminal");
  // The question gives focus back in its close event, just after it stops being open.
  await until("terminal focused again", () => w.execute('return !document.querySelector("dialog.confirm-action") && !!document.activeElement?.closest(".xterm")'));
  await w.keys(..."echo alive$((1+1))", "\uE007");
  await until("focus returned to a live shell", async () => /alive2/.test(await screen()));
  await closeTab();
  await until("asks again", asked);
  await answer("Close terminal");
  await until("closed", async () => (await tabs()) === 0);

  const menu = name => w.execute(`const row=[...document.querySelectorAll("span,div")].filter(e=>e.textContent.trim()===arguments[0]).at(-1);
    row.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:90,clientY:200,button:2}))`, [name]);
  for (const [name, folder] of [["C++ MT Console", "CppConsole"], ["C# MT Console", "CSharpConsole"]]) {
    await menu(name);
    await until("delete item", () => click("Delete Project"));
    const heading = await until("delete dialog", () => w.execute('return document.body.innerText.match(/Delete project — .*/)?.[0]'));
    assert.equal(heading, `Delete project — ${name}`);
    await app.screenshot(`delete-${folder}`);
    await click("Cancel");
    await menu(name);
    await until("terminal item", () => click("Open in Integrated Terminal"));
    await until(`${folder} terminal`, () => w.execute('return document.querySelector(".term-tab.selected button")?.title.endsWith("/"+arguments[0])', [folder]));
  }
});
