// Nothing changes before Rename is pressed: leave at every step.
import { test } from "node:test";
import { project, start, openSolution, switchToLabel, ownProcesses, sleep, options, note, snapshot, differ, at, ask, tabs, clickTab, F2, WebDriver } from "./lib.mjs";

const M = `export function area(size: number) { return size; }\n`;
const FILES = { "src/m.ts": M, "src/u1.ts": `import { area } from "./m";\nexport const v = area(1);\n` };
const SERVER = /tsc --lsp --stdio/;

async function begin(t, name, two = false) {
  const lab = await project(t, FILES);
  const { app, ed } = await start(t, name);
  const A = await openSolution(app, lab.cln, "lab");
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
  const B = two ? await openSolution(app, lab.cln, "lab") : null;
  if (two) { await app.invoke("focus_linked_window", { targetLabel: A }); await switchToLabel(app, A); await sleep(1000); }
  return { lab, app, ed, A, B, clean: await snapshot(lab.root) };
}
const state = async (w, title) => note(title, { dialog: (await w.ed.renaming()).replace(/\s+/g, " "), disk: differ(w.clean, await snapshot(w.lab.root)), tabs: await tabs(w.app), text: await w.ed.text() });
const frozen = async (w, work) => {
  const pids = await ownProcesses(w.app, SERVER);
  for (const pid of pids) process.kill(pid, "SIGSTOP");
  try { return await work(); } finally { for (const pid of pids) { try { process.kill(pid, "SIGCONT"); } catch {} } }
};
const open = async (w) => { await w.ed.escape(); await w.ed.goTo(at(M, "area")); await w.app.wd.keys(F2); await w.ed.waitRename(/^Rename /); await sleep(200); };

test("Escape and Cancel with the box, the search and the list up; Enter held down", options, async (t) => {
  const w = await begin(t, "v2-g-escape");
  await open(w); await w.app.wd.keys(WebDriver.KEYS.ESCAPE); await sleep(500); await state(w, "Escape at the name box");
  await open(w); await w.app.wd.keys(..."zone");
  await frozen(w, async () => { await w.app.wd.keys(WebDriver.KEYS.ENTER); await sleep(700); note("searching", await w.ed.renaming()); await w.app.wd.keys(WebDriver.KEYS.ESCAPE); await sleep(500); await w.ed.press("Cancel").catch((e) => note("cancel while searching", e.message.slice(0, 120))); await sleep(500); });
  await sleep(2000); await state(w, "left while searching");
  await ask(w.app, w.ed, at(M, "area"), "zone"); await w.app.wd.keys(WebDriver.KEYS.ESCAPE); await sleep(800); await state(w, "Escape with the list up");
  await open(w); await w.app.wd.keys(..."zone"); await w.app.wd.keys(WebDriver.KEYS.ENTER, WebDriver.KEYS.ENTER, WebDriver.KEYS.ENTER); await sleep(3000); await state(w, "Enter three times at once");
});

test("the window hidden or closed while searching and with the list up", options, async (t) => {
  for (const [title, searching, close] of [["hidden with the list up", false, false], ["hidden while searching", true, false], ["closed with the list up", false, true], ["closed while searching", true, true]]) {
    const w = await begin(t, `v2-g-${title.replace(/\W+/g, "-")}`, true);
    const leave = async () => {
      await switchToLabel(w.app, w.B);
      for (let n = 0; ; n += 1) {
        try { await w.app.invoke(close ? "close_linked_window" : "set_linked_window_visible", { targetLabel: w.A, visible: false }); break; }
        catch (error) { if (n > 30) { note(`${title}: refused`, error.message.slice(0, 200)); break; } await sleep(100); }
      }
      await sleep(1500);
    };
    if (searching) { await open(w); await w.app.wd.keys(..."zone"); await frozen(w, async () => { await w.app.wd.keys(WebDriver.KEYS.ENTER); await sleep(500); await leave(); }); }
    else { await ask(w.app, w.ed, at(M, "area"), "zone"); await leave(); }
    await sleep(2000);
    note(title, { disk: differ(w.clean, await snapshot(w.lab.root)) });
    if (!close) {
      await w.app.invoke("set_linked_window_visible", { targetLabel: w.A, visible: true }); await sleep(5000);
      await switchToLabel(w.app, w.A);
      await state(w, `${title}, shown again`);
    }
    await w.app.close();
  }
});

test("names at the edges", options, async (t) => {
  const w = await begin(t, "v2-g-names");
  await open(w);
  const out = {};
  for (const name of ["", "1a", "a b", "a-b", "class", "await", "string", "undefined", "#x", "area", " zone", "zone ", "let", "of", "async", "type", "arguments", "as", "from", "get", "π", "$", "_", "a\u200db"]) {
    await w.app.wd.execute(`const i = document.querySelector("input[aria-label='New name']"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, arguments[0]); i.dispatchEvent(new Event("input", { bubbles: true }));`, [name]);
    await sleep(150);
    out[JSON.stringify(name)] = await w.app.wd.execute(`const d = document.querySelector("[role=dialog][aria-label^=Rename]"); const b = [...d.querySelectorAll("button")].at(-1); return (b.disabled ? "no: " : "allowed") + (d.querySelector("[role=alert]")?.innerText ?? "");`);
  }
  note("names", out);
  await w.ed.press("Cancel"); await state(w, "after");
});
