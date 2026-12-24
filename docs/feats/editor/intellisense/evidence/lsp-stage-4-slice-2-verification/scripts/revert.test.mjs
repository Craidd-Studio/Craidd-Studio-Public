// Revert after the files have moved on.
import { test } from "node:test";
import { project, start, openSolution, switchToLabel, sleep, options, note, snapshot, differ, at, ask, apply, revert, tabs, clickTab, closeTabButton, saveTab, WebDriver, F2 } from "./lib.mjs";

const M = `export function area(size: number) { return size; }\n`;
const u = (n) => `import { area } from "./m";\nexport const v${n} = area(1);\n`;
const FILES = { "src/m.ts": M, "src/open.ts": u(0), "src/u1.ts": u(1), "src/u2.ts": u(2) };

async function renamed(t, name, { two = false } = {}) {
  const lab = await project(t, FILES);
  const { app, ed } = await start(t, name);
  const A = await openSolution(app, lab.cln, "lab");
  await ed.open("src", "open.ts"); await sleep(700);
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
  let B = null;
  if (two) { B = await openSolution(app, lab.cln, "lab"); await app.invoke("focus_linked_window", { targetLabel: A }); await switchToLabel(app, A); await sleep(700); }
  const clean = await snapshot(lab.root);
  await ask(app, ed, at(M, "area"), "zone");
  note("said", await apply(app, ed));
  return { lab, app, ed, A, B, clean };
}
async function tryRevert(w, title) {
  const before = await snapshot(w.lab.root);
  const open = await w.ed.text(), strip = await tabs(w.app);
  const said = await revert(w.app, w.ed);
  await sleep(600);
  note(title, { said: said.replace(/\s+/g, " ") || "(panel gone)", diskChangedByRevert: differ(before, await snapshot(w.lab.root)), editorChanged: (await w.ed.text()) !== open, tabsBefore: strip, tabsAfter: await tabs(w.app) });
  return said;
}

test("after saving, and after a written file was changed by another program", options, async (t) => {
  const w = await renamed(t, "v2-r-external");
  for (const f of ["m.ts", "open.ts"]) await saveTab(w.app, w.ed, f);
  await w.lab.write("src/u2.ts", `// theirs\n${u(2).replaceAll("area", "zone")}`); await sleep(1500);
  await tryRevert(w, "external change");
  note("u1", await w.lab.read("src/u1.ts"));
});

test("after a further edit in an open file", options, async (t) => {
  const w = await renamed(t, "v2-r-edit");
  await clickTab(w.app, "open.ts"); await w.ed.goTo("3:1"); await w.app.wd.keys(..."// more"); await sleep(700);
  await tryRevert(w, "further edit");
});

test("after closing a saved tab, then opening it again", options, async (t) => {
  const w = await renamed(t, "v2-r-closed");
  for (const f of ["open.ts", "m.ts"]) await saveTab(w.app, w.ed, f);
  await closeTabButton(w.app, "open.ts");
  await tryRevert(w, "tab closed");
  await w.ed.open("src", "open.ts"); await sleep(1000);
  await tryRevert(w, "tab opened again");
  for (const f of ["open.ts", "m.ts"]) await saveTab(w.app, w.ed, f);
  note("differs from the start", differ(w.clean, await snapshot(w.lab.root)));
});

test("after closing an unsaved renamed tab and discarding", options, async (t) => {
  const w = await renamed(t, "v2-r-discard");
  await closeTabButton(w.app, "open.ts");
  await w.app.wd.execute(`[...document.querySelectorAll("button")].find((b) => /^(Discard|Don.t save|Close without saving)/i.test(b.textContent.trim()) && b.getBoundingClientRect().height > 0)?.click();`);
  await sleep(700);
  note("tabs", await tabs(w.app));
  await tryRevert(w, "discarded tab");
  await w.ed.open("src", "open.ts"); await sleep(1000);
  await tryRevert(w, "discarded tab opened again");
  note("open.ts on disk", await w.lab.read("src/open.ts"));
});

test("a written file opened afterwards, typed in but not saved, then Revert, then Save", options, async (t) => {
  const w = await renamed(t, "v2-r-dirty-written");
  await w.ed.open("src", "u1.ts"); await sleep(1500);
  await w.ed.goTo("3:1"); await w.app.wd.keys(..."// typed after the rename"); await sleep(700);
  await tryRevert(w, "own unsaved edit in a written file");
  note("u1 on disk", await w.lab.read("src/u1.ts")); note("u1 in editor", await w.ed.text());
  await w.app.screenshot("dirty-written");
  await w.ed.focus(); await w.app.wd.keys([WebDriver.KEYS.CONTROL, "s"]); await sleep(1500);
  note("after Ctrl+S", { disk: await w.lab.read("src/u1.ts"), tabs: await tabs(w.app), page: await w.app.wd.execute(`return [...document.querySelectorAll("[role=dialog], [role=alert], [role=alertdialog]")].map((e) => e.innerText.replace(/\\s+/g, " ").slice(0, 250));`) });
  await w.app.screenshot("dirty-written-saved");
});

test("a written file has unsaved changes in another window", options, async (t) => {
  const w = await renamed(t, "v2-r-other", { two: true });
  await w.app.invoke("focus_linked_window", { targetLabel: w.B }); await switchToLabel(w.app, w.B); await sleep(700);
  await w.ed.open("src", "u1.ts"); await sleep(700); await w.ed.goTo("3:1"); await w.app.wd.keys(..."// mine"); await sleep(1500);
  await w.app.invoke("focus_linked_window", { targetLabel: w.A }); await switchToLabel(w.app, w.A); await sleep(1000);
  await tryRevert(w, "unsaved elsewhere");
});

test("a second rename started and cancelled keeps Revert; hiding the window loses it", options, async (t) => {
  const w = await renamed(t, "v2-r-second", { two: true });
  await ask(w.app, w.ed, at(M, "area"), "other");
  await w.ed.press("Cancel"); await sleep(500);
  note("panel after cancelled second rename", await w.ed.renaming());
  await tryRevert(w, "after a cancelled second rename");
  await ask(w.app, w.ed, at(M, "area"), "zone");
  await apply(w.app, w.ed);
  for (const f of ["m.ts", "open.ts"]) await saveTab(w.app, w.ed, f);
  await w.app.invoke("focus_linked_window", { targetLabel: w.B }); await switchToLabel(w.app, w.B);
  await w.app.invoke("set_linked_window_visible", { targetLabel: w.A, visible: false }); await sleep(1500);
  await w.app.invoke("set_linked_window_visible", { targetLabel: w.A, visible: true }); await sleep(5000);
  await switchToLabel(w.app, w.A);
  note("panel after hide and show", await w.ed.renaming() || "(none)");
});

test("Undo in every open file first, then Revert", options, async (t) => {
  const w = await renamed(t, "v2-r-undo");
  for (const f of ["open.ts", "m.ts"]) { await clickTab(w.app, f); await w.ed.focus(); await w.app.wd.keys([WebDriver.KEYS.CONTROL, "z"]); await sleep(600); note(`${f} after Undo`, await w.ed.text()); }
  await tryRevert(w, "after Undo");
  note("differs from the start", differ(w.clean, await snapshot(w.lab.root)));
});
