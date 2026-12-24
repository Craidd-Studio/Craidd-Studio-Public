// The other ways a file's bytes are read and written: Save As, reload, the conflict dialog, a hidden window, rename and Revert.
import { test } from "node:test";
import { project, start, openSolution, switchToLabel, sleep, note, tabs, clickTab, saveTab, dialogs, snapshot, differ, at, ask, apply, revert, options, WebDriver } from "./lib.mjs";
import { readFile, writeFile } from "node:fs/promises";

const MARK = "\uFEFF", show = (s) => JSON.stringify(s).replaceAll(MARK, "[MARK]");
const dot = async (app, name) => (await tabs(app)).find((t) => t.startsWith(name))?.replace(/ \*$/, "").slice(name.length).trim() || "none";
const focusWindow = async (app) => { await app.wd.execute("window.dispatchEvent(new Event('focus'));"); await sleep(1500); };
const typeStart = async (app, ed, name) => { await clickTab(app, name); await ed.goTo("1:1"); await app.wd.keys("x"); await sleep(250); };

async function begin(t, name, files) {
  const lab = await project(t, files);
  const { app, ed } = await start(t, name);
  const label = await openSolution(app, lab.cln, "lab");
  const disk = async (f) => show(await readFile(lab.path(f), "utf8"));
  return { lab, app, ed, label, disk };
}
/** The native Save As dialog answers with `path`. */
const chooses = (app, path) => app.wd.execute(`const real = window.__realFetch ??= window.fetch; window.fetch = async (url, init) => String(url).includes("dialog%7Csave") ? new Response(JSON.stringify(arguments[0]), { headers: { "Content-Type": "application/json", "Tauri-Response": "ok" } }) : real(url, init);`, [path]);
const menu = async (app, label) => {
  await app.wd.execute(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "File").click();`); await sleep(300);
  await app.wd.execute(`[...document.querySelectorAll("button, [role=menuitem]")].find((b) => b.textContent.trim().startsWith(arguments[0])).click();`, [label]); await sleep(1500);
};

test("Save As", options, async (t) => {
  const w = await begin(t, "v3-saveas", { "src/marked.txt": `${MARK}one\ntwo`, "src/plain.txt": "one\r\ntwo\r\n" });
  for (const f of ["marked.txt", "plain.txt"]) { await w.ed.open("src", f); await sleep(600); }
  for (const [from, to] of [["marked.txt", "marked-copy.txt"], ["plain.txt", "plain-copy.txt"]]) {
    await clickTab(w.app, from); await chooses(w.app, w.lab.path(`src/${to}`)); await menu(w.app, "Save As");
    note(`Save As ${from}`, { copy: await w.disk(`src/${to}`).catch(() => "NOT WRITTEN"), original: await w.disk(`src/${from}`), tab: await dot(w.app, to) });
    await focusWindow(w.app);
    await typeStart(w.app, w.ed, to); await saveTab(w.app, w.ed, to);
    note(`then typed in ${to}`, { disk: await w.disk(`src/${to}`), tab: await dot(w.app, to) });
  }
  // Save As with an unsaved edit, over an existing file of the other kind.
  await w.ed.open("src", "marked.txt"); await typeStart(w.app, w.ed, "marked.txt");
  await chooses(w.app, w.lab.path("src/over.txt")); await w.lab.write("src/over.txt", "old\n"); await menu(w.app, "Save As");
  note("Save As with an edit onto a plain file", { disk: await w.disk("src/over.txt"), original: await w.disk("src/marked.txt"), tab: await dot(w.app, "over.txt") });
});

test("reload of a clean tab after another program writes the file", options, async (t) => {
  const w = await begin(t, "v3-reload", { "src/a.txt": `${MARK}one\n`, "src/b.txt": "one\n", "src/c.txt": `${MARK}one\n`, "src/z.txt": "z\n" });
  for (const f of ["a.txt", "b.txt", "c.txt", "z.txt"]) { await w.ed.open("src", f); await sleep(600); }
  const changes = [["a.txt", `${MARK}other\n`, "marked, stays marked"], ["b.txt", `${MARK}one\n`, "plain, gains a mark"], ["c.txt", "one\n", "marked, loses its mark"]];
  for (const by of ["focus", "switching to the tab"]) for (const [f, text, what] of changes) {
    const body = by === "focus" ? text : text.replace(/\n$/, "again\n");
    await clickTab(w.app, "z.txt"); await w.lab.write(`src/${f}`, body);
    if (by === "focus") await focusWindow(w.app);
    await clickTab(w.app, f); await sleep(1200);
    const after = { shows: show(await w.ed.text()), dot: await dot(w.app, f) };
    await typeStart(w.app, w.ed, f); await saveTab(w.app, w.ed, f);
    note(`${what}, by ${by}`, { ...after, saved: await w.disk(`src/${f}`), exact: (await readFile(w.lab.path(`src/${f}`), "utf8")) === body.replace(/^(\uFEFF?)/, "$1x"), dotAfter: await dot(w.app, f), asked: await dialogs(w.app) });
  }
});

test("a dirty tab: same bytes rewritten, then another program's change, Load Latest and Overwrite", options, async (t) => {
  const w = await begin(t, "v3-conflict", { "src/a.txt": `${MARK}one\ntwo\n`, "src/b.txt": `${MARK}one\ntwo\n` });
  for (const f of ["a.txt", "b.txt"]) { await w.ed.open("src", f); await sleep(600); await typeStart(w.app, w.ed, f); }
  await writeFile(w.lab.path("src/a.txt"), `${MARK}one\ntwo\n`); await focusWindow(w.app);
  note("same bytes rewritten under a dirty tab", { dot: await dot(w.app, "a.txt") });
  for (const [f, button] of [["a.txt", "Load Latest (discard mine)"], ["b.txt", "Overwrite"]]) {
    await w.lab.write(`src/${f}`, `${MARK}theirs\n`); await focusWindow(w.app);
    await saveTab(w.app, w.ed, f);
    const asked = await dialogs(w.app);
    await w.app.wd.execute(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === arguments[0]).click();`, [button]); await sleep(1500);
    note(`${button}`, { asked: asked.join(" ").slice(0, 90), disk: await w.disk(`src/${f}`), dot: await dot(w.app, f) });
    await typeStart(w.app, w.ed, f); await saveTab(w.app, w.ed, f);
    note(`typed after ${button}`, { disk: await w.disk(`src/${f}`), dot: await dot(w.app, f), asked: await dialogs(w.app) });
  }
});

test("tabs restored by hide and show", options, async (t) => {
  const w = await begin(t, "v3-restored", { "src/a.txt": `${MARK}one\n`, "src/b.txt": `${MARK}one\n`, "src/c.txt": "one\n" });
  const B = await openSolution(w.app, w.lab.cln, "lab");
  for (const f of ["a.txt", "b.txt", "c.txt"]) { await w.ed.open("src", f); await sleep(600); }
  const clean = await snapshot(w.lab.root);
  await switchToLabel(w.app, w.label);
  await w.app.invoke("set_linked_window_visible", { targetLabel: B, visible: false }); await sleep(1500);
  await w.app.invoke("set_linked_window_visible", { targetLabel: B, visible: true }); await sleep(5000);
  await w.app.invoke("focus_linked_window", { targetLabel: B }); await switchToLabel(w.app, B); await sleep(1500);
  note("restored tabs", await tabs(w.app));
  for (const f of ["a.txt", "b.txt", "c.txt"]) await saveTab(w.app, w.ed, f);
  note("saved without typing, files changed", differ(clean, await snapshot(w.lab.root)));
  for (const f of ["a.txt", "b.txt", "c.txt"]) { await typeStart(w.app, w.ed, f); await saveTab(w.app, w.ed, f); note(`restored ${f} typed`, { disk: await w.disk(`src/${f}`), dot: await dot(w.app, f) }); }
});

const M = `${MARK}export const area = 1;\n`, U = `${MARK}import { area } from "./m";\nexport {};\nconsole.log(area);\n`;
for (const [text, second] of [["identical", U], ["different", U.replace("log(area)", "info(area)")]]) for (const first of ["use", "declaring"]) {
  test(`rename and Revert, ${text} text in the two users, ${first} file opened first`, options, async (t) => {
    const w = await begin(t, "v3-rename-mark", { "src/m.ts": M, "src/u1.ts": U, "src/u2.ts": second, "src/plain.ts": U.slice(1).replace(/\n/g, "\r\n").replace(/\r\n$/, "") });
    const order = first === "use" ? ["u1.ts", "u2.ts", "plain.ts", "m.ts"] : ["m.ts", "u1.ts", "u2.ts", "plain.ts"];
    for (const f of order) { await w.ed.open("src", f); await sleep(700); }
    await clickTab(w.app, "m.ts"); await w.ed.waitChip(/^typescript$/); await sleep(1500);
    const clean = await snapshot(w.lab.root);
    await ask(w.app, w.ed, at(M, "area"), "zone");
    await apply(w.app, w.ed);
    for (const f of order) await saveTab(w.app, w.ed, f);
    const wrong = [];
    for (const f of order) {
      const was = f === "m.ts" ? M : f === "u1.ts" ? U : f === "u2.ts" ? second : U.slice(1).replace(/\n/g, "\r\n").replace(/\r\n$/, "");
      const now = await readFile(w.lab.path(`src/${f}`), "utf8");
      if (now !== was.replaceAll("area", "zone")) wrong.push(`${f}: ${show(now)}`);
    }
    await focusWindow(w.app);
    const afterRename = (await tabs(w.app)).filter((x) => /\[/.test(x));
    await revert(w.app, w.ed);
    for (const f of order) await saveTab(w.app, w.ed, f);
    note(t.name, { renamedExact: wrong.length ? wrong : true, dots: afterRename, differsAfterRevertAndSave: differ(clean, await snapshot(w.lab.root)), dotsAtEnd: (await tabs(w.app)).filter((x) => /\[/.test(x)) });
  });
}
