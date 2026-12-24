// Open files that are not in front: are they edited, marked unsaved, saved and reverted like the one in front?
import { test } from "node:test";
import { project, start, openSolution, switchToLabel, sleep, options, note, snapshot, differ, typeCheck, at, ask, apply, revert, tabs, clickTab, closeTabButton, dialogs, saveTab, WebDriver, symlink, mkdir } from "./lib.mjs";

const M = `export function area(size: number) { return size; }\n`;
const u = (n) => `import { area } from "./m";\nexport const v${n} = area(${n});\n`;
const FILES = { "src/m.ts": M, "src/u1.ts": u(1), "src/u2.ts": u(2), "src/u3.ts": u(3) };
const bare = (s) => s.replace(/ \*$/, "");

async function begin(t, name, files, opened) {
  const lab = await project(t, files);
  const { app, ed } = await start(t, name);
  const label = await openSolution(app, lab.cln, "lab");
  for (const f of opened) { await ed.open("src", f); await sleep(700); }
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
  return { lab, app, ed, label, clean: await snapshot(lab.root) };
}
async function renameZone(w, name) {
  const list = await ask(w.app, w.ed, at(M, "area"), "zone");
  note(`${name} list`, list);
  const said = await apply(w.app, w.ed);
  note(`${name} said`, said);
}

test("three background tabs: dots, close warning, Undo, Save, Revert", options, async (t) => {
  const w = await begin(t, "v2-tabs", FILES, ["u1.ts", "u2.ts", "u3.ts"]);
  await renameZone(w, "background");
  note("tabs after rename", await tabs(w.app));
  await w.app.screenshot("tabs-after");
  await closeTabButton(w.app, "u2.ts");
  note("close u2 asks", await dialogs(w.app)); note("tabs", await tabs(w.app));
  await w.app.screenshot("close-u2");
  await w.ed.press("Cancel").catch(() => {});
  await w.app.wd.execute(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Cancel" && b.getBoundingClientRect().height > 0)?.click();`);
  await sleep(400);
  await clickTab(w.app, "u1.ts"); note("u1 text", await w.ed.text());
  await w.ed.focus(); await w.app.wd.keys([WebDriver.KEYS.CONTROL, "z"]); await sleep(600);
  note("u1 after one Undo", { text: await w.ed.text(), tabs: await tabs(w.app) });
  await w.app.wd.keys([WebDriver.KEYS.CONTROL, "y"]); await sleep(600);
  for (const f of ["m.ts", "u1.ts", "u2.ts", "u3.ts"]) await saveTab(w.app, w.ed, f);
  note("changed after saving", differ(w.clean, await snapshot(w.lab.root)));
  note("type check", typeCheck(w.lab.root).trim() || "clean");
  note("revert says", await revert(w.app, w.ed) || "(panel gone)");
  note("tabs after Revert", await tabs(w.app));
  note("differs on disk before saving", differ(w.clean, await snapshot(w.lab.root)));
  for (const f of ["m.ts", "u1.ts", "u2.ts", "u3.ts"]) await saveTab(w.app, w.ed, f);
  note("differs after saving", differ(w.clean, await snapshot(w.lab.root)));
});

test("tabs restored by hide and show, never clicked in the new page", options, async (t) => {
  const lab = await project(t, FILES);
  const { app, ed } = await start(t, "v2-restored");
  const A = await openSolution(app, lab.cln, "lab");
  const B = await openSolution(app, lab.cln, "lab");
  for (const f of ["u1.ts", "u2.ts", "u3.ts", "m.ts"]) { await ed.open("src", f); await sleep(700); }
  await switchToLabel(app, A);
  await app.invoke("set_linked_window_visible", { targetLabel: B, visible: false }); await sleep(1500);
  await app.invoke("set_linked_window_visible", { targetLabel: B, visible: true }); await sleep(5000);
  await app.invoke("focus_linked_window", { targetLabel: B }); await switchToLabel(app, B); await sleep(1500);
  note("restored tabs", await tabs(app));
  await clickTab(app, "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
  const clean = await snapshot(lab.root);
  const w = { app, ed, lab, clean };
  await renameZone(w, "restored");
  note("tabs after rename", await tabs(app));
  await app.screenshot("restored");
  for (const f of ["m.ts", "u1.ts", "u2.ts", "u3.ts"]) await saveTab(app, ed, f).catch((e) => note(`save ${f}`, e.message));
  note("changed after saving", differ(clean, await snapshot(lab.root)));
  note("type check", typeCheck(lab.root).trim() || "clean");
});

test("open files with a byte-order mark and CRLF: rename, save, Revert, save", options, async (t) => {
  const files = { "src/m.ts": M, "src/bom.ts": `\uFEFF${u(1)}`, "src/crlf.ts": u(2).replaceAll("\n", "\r\n"), "src/both.ts": `\uFEFF${u(3).replaceAll("\n", "\r\n")}`, "src/mixed.ts": `import { area } from "./m";\r\nexport const v4 = area(4);\nexport const w4 = 1;\r\n` };
  const names = ["bom.ts", "crlf.ts", "both.ts", "mixed.ts"];
  const w = await begin(t, "v2-eol", files, names);
  await renameZone(w, "eol");
  for (const f of ["m.ts", ...names]) await saveTab(w.app, w.ed, f);
  for (const f of names) note(`after rename ${f}`, JSON.stringify(await w.lab.read(`src/${f}`)));
  note("revert says", await revert(w.app, w.ed) || "(panel gone)");
  for (const f of ["m.ts", ...names]) await saveTab(w.app, w.ed, f);
  note("differs after Revert and Save", differ(w.clean, await snapshot(w.lab.root)));
  for (const f of names) note(`after revert ${f}`, JSON.stringify(await w.lab.read(`src/${f}`)));
});

test("CONTROL: the same files typed into and saved without any rename", options, async (t) => {
  const files = { "src/m.ts": M, "src/bom.ts": `\uFEFF${u(1)}`, "src/mixed.ts": `import { area } from "./m";\r\nexport const v4 = area(4);\nexport const w4 = 1;\r\n` };
  files["src/sep.ts"] = 'export const s = "x\u2028y";\n';
  const w = await begin(t, "v2-eol-control", files, ["bom.ts", "mixed.ts", "sep.ts"]);
  for (const f of ["bom.ts", "mixed.ts", "sep.ts"]) {
    await clickTab(w.app, f); await w.ed.goTo("2:1"); await w.app.wd.keys(" "); await w.app.wd.keys(WebDriver.KEYS.BACKSPACE ?? "\uE003"); await sleep(400);
    await w.ed.focus(); await w.app.wd.keys("x"); await w.app.wd.keys("\uE003"); await saveTab(w.app, w.ed, f);
    note(`control ${f}`, JSON.stringify(await w.lab.read(`src/${f}`)));
  }
  note("differs", differ(w.clean, await snapshot(w.lab.root)));
});

test("the same file open under its own name and through a link", options, async (t) => {
  const lab = await project(t, { ...FILES });
  await mkdir(lab.path("links"), { recursive: true });
  await symlink("../src/u1.ts", lab.path("links/linked.ts"));
  const { app, ed } = await start(t, "v2-link");
  await openSolution(app, lab.cln, "lab");
  await ed.open("links", "linked.ts"); await sleep(700);
  await ed.open("src", "u1.ts"); await sleep(700);
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
  note("tabs", await tabs(app));
  const clean = await snapshot(lab.root);
  await renameZone({ app, ed, lab, clean }, "link");
  note("tabs after", await tabs(app));
  for (const f of ["u1.ts", "linked.ts"]) { await clickTab(app, f); note(`${f} shows`, await ed.text()); }
  for (const f of ["m.ts", "u1.ts"]) await saveTab(app, ed, f);
  note("u1 after saving", await lab.read("src/u1.ts"));
});
