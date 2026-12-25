// Project-wide rename (S4-7c): the name rules, and all-or-nothing across open and unopened files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyRename, isName, nameProblem, planRename, revertRename } from "../src/lib/lsp/rename.ts";
import { providerAvailable } from "../src/lib/lsp/providers.ts";

test("names the server would accept but the language does not are refused", () => {
  for (const bad of ["", " ", "not valid", "a-b", "1st", "class", "await", "string", "undefined", "a.b", "a;b", "zone ", "😀", "a\n", "#area"]) assert.ok(nameProblem("area", bad), JSON.stringify(bad));
  for (const good of ["zone", "$", "_x1", "Größe", "変数", "of", "async", "type"]) assert.equal(nameProblem("area", good), null, good);
  assert.match(nameProblem("area", "area"), /already/);
  assert.match(nameProblem("#area", "zone"), /keep its #/);
  assert.equal(nameProblem("#area", "#zone"), null);
  assert.ok(!isName("content-type") && !isName("./a") && isName("area"));
});

test("rename is offered only for a server whose adapter asked for it", () => {
  assert.equal(providerAvailable({ rename: true }, "rename"), true);
  assert.equal(providerAvailable({ rename: true }, "prepareRename"), true);
  for (const caps of [{ rename: false }, {}, null, { rename: true, syncUnusable: "x" }]) assert.equal(providerAvailable(caps, "rename"), false);
});

const target = { fileId: "/s/a.ts", session: 1, line: 0, character: 0, old: "area" };
/** Open files hold one line each; `disk` stands for the files that are not open. */
function lab(open = { "/s/a.ts": "area(area)", "/s/b.ts": "area" }, disk = { "/s/c.ts": "area" }) {
  const log = [], history = {}, versions = Object.fromEntries(Object.keys(open).map((f) => [f, 1]));
  const all = (text) => [...text.matchAll(/\barea\b/g)].map((m) => ({ range: { start: { line: 0, character: m.index }, end: { line: 0, character: m.index + 4 } }, newText: "zone" }));
  const set = (file, text) => { open[file] = text; versions[file] += 1; };
  const host = {
    tabs: () => Object.keys(open).map((fileId) => ({ fileId, name: fileId.slice(3), dirty: false, inSync: true, readOnly: false, ...host.state[fileId] })),
    state: {}, settle: async () => { log.push("settle"); }, onServer: () => true, stamp: (file) => `1/${versions[file]}`,
    ask: async () => ({ ticket: log.push("ask"), notes: [], files: [
      ...Object.entries(open).filter(([, text]) => all(text).length).map(([path, text]) => ({ path, name: path.slice(3), count: all(text).length, tab: path, edits: all(text), hash: "", hasNewName: false })),
      ...Object.entries(disk).map(([path, text]) => ({ path, name: path.slice(3), count: 1, tab: null, edits: [], hash: text, hasNewName: false }))] }),
    text: (file) => open[file], textAt: (file, { start, end }) => open[file].slice(start.character, end.character),
    edit: (file, edits) => {
      (history[file] ??= []).push(open[file]);
      let text = open[file], shift = 0; const back = [];
      for (const e of edits) {
        const at = e.range.start.character + shift, end = e.range.end.character + shift;
        back.push({ range: { start: { line: 0, character: at }, end: { line: 0, character: at + e.newText.length } }, newText: text.slice(at, end) });
        text = text.slice(0, at) + e.newText + text.slice(end); shift += e.newText.length - (end - at);
      }
      set(file, text); log.push(`edit ${file}`);
      return back;
    },
    undo: (file) => { set(file, history[file].pop()); log.push(`undo ${file}`); },
    publish: async () => { log.push("publish"); },
    write: async (ticket, revert) => { log.push(revert ? "put back" : "write"); for (const f of Object.keys(disk)) disk[f] = revert ? "area" : "zone"; },
  };
  return { host, open, disk, log, set };
}
const texts = ({ open, disk }) => ({ ...open, ...disk });

test("nothing changes before the user confirms; then open files are edited, the window is held, and the rest is written", async () => {
  const l = lab(), before = texts(l);
  const plan = await planRename(l.host, target, "zone");
  assert.deepEqual([texts(l), l.log], [before, ["settle", "ask"]]);
  assert.deepEqual(plan.files.map((f) => [f.name, f.count, f.tab !== null]), [["a.ts", 2, true], ["b.ts", 1, true], ["c.ts", 1, false]]);
  const { applied } = await applyRename(l.host, target, "zone", plan);
  assert.deepEqual(texts(l), { "/s/a.ts": "zone(zone)", "/s/b.ts": "zone", "/s/c.ts": "zone" });
  assert.deepEqual(l.log.slice(2), ["settle", "ask", "edit /s/a.ts", "edit /s/b.ts", "publish", "write"]);
  assert.deepEqual([applied.edits, applied.written, applied.open.length], [4, 1, 2]);
  l.host.undo("/s/b.ts"); // the user undid one file; Revert finishes the rest
  await revertRename(l.host, applied);
  assert.deepEqual(texts(l), before);
});

test("a write that fails, or a window that cannot be held, leaves every file as it was", async () => {
  for (const step of ["write", "publish"]) {
    const l = lab(), before = texts(l);
    const plan = await planRename(l.host, target, "zone");
    l.host[step] = async () => { throw new Error("disk full. Every file was put back as it was."); };
    await assert.rejects(applyRename(l.host, target, "zone", plan), /disk full/);
    assert.deepEqual(texts(l), before, step);
    l.host.undo = () => { throw new Error("no"); };
    await assert.rejects(applyRename(l.host, target, "zone", await planRename(l.host, target, "zone")), /disk full.*still have the new name: a\.ts, b\.ts/);
  }
});

test("anything that changed since the list was shown is shown again instead of applied", async () => {
  for (const change of [(l) => l.set("/s/b.ts", "area area"), (l) => l.set("/s/b.ts", "area"), (l) => { l.disk["/s/c.ts"] = "// x area"; }, (l) => { l.disk["/s/d.ts"] = "area"; }]) {
    const l = lab();
    const plan = await planRename(l.host, target, "zone");
    change(l);
    const before = texts(l);
    const { changed } = await applyRename(l.host, target, "zone", plan);
    assert.ok(changed, String(change));
    assert.deepEqual(texts(l), before);
    assert.ok((await applyRename(l.host, target, "zone", changed)).applied, "the new list can be applied");
  }
  const l = lab();
  const ask = l.host.ask;
  l.host.ask = async () => { const plan = await ask(); l.set("/s/b.ts", "area "); return plan; };
  await assert.rejects(planRename(l.host, target, "zone"), /changed while the language server was working/);
});

test("an open file that cannot take the edits refuses the rename by name", async () => {
  for (const [state, why] of [[{ readOnly: true }, /b\.ts is open read-only/], [{ dirty: true, inSync: false }, /b\.ts has changed on disk/]]) {
    const l = lab();
    l.host.state["/s/b.ts"] = state;
    await assert.rejects(planRename(l.host, target, "zone"), why);
  }
  const unseen = lab();
  unseen.host.state["/s/b.ts"] = { dirty: true };
  unseen.host.onServer = (file) => file !== "/s/b.ts";
  await assert.rejects(planRename(unseen.host, target, "zone"), /b\.ts has unsaved changes that the language server cannot see/);
  const stale = lab();
  const ask = stale.host.ask;
  stale.host.ask = async () => { const plan = await ask(); plan.files[1].edits[0].range.end.character = 3; return plan; };
  await assert.rejects(planRename(stale.host, target, "zone"), /b\.ts is not what the language server has/);
});

test("Revert refuses, whole, when a file has changed since or was closed", async () => {
  for (const [change, why] of [[(l) => l.set("/s/b.ts", "zone + 1"), /b\.ts has changed since/], [(l) => { delete l.open["/s/b.ts"]; }, /b\.ts has been closed/], [(l) => { l.host.write = async () => { throw new Error("c.ts has changed"); }; }, /c\.ts has changed/]]) {
    const l = lab();
    const { applied } = await applyRename(l.host, target, "zone", await planRename(l.host, target, "zone"));
    change(l);
    const before = texts(l);
    await assert.rejects(revertRename(l.host, applied), why);
    assert.deepEqual(texts(l), before);
  }
});

test("a new name that is already used in an open or unopened file is pointed out", async () => {
  const l = lab({ "/s/a.ts": "area + zones" }, {});
  assert.deepEqual((await planRename(l.host, target, "zone")).notes, []);
  l.set("/s/a.ts", "area + zone");
  assert.match((await planRename(l.host, target, "zone")).notes[0], /"zone" is already used in a\.ts/);
});

test("a name exported with exports.name = is refused where it is declared, since its uses elsewhere are unknown", async () => {
  const lab1 = (file, text) => { const l = lab({ [file]: text }); l.host.textAt = (f, { start, end }) => l.open[f].slice(start.character, end.line > start.line ? undefined : end.character); return l; };
  for (const text of ["exports.area = area", "module.exports.area = 1", "a = exports . area = f"]) {
    const l = lab1("/s/a.cjs", text);
    await assert.rejects(planRename(l.host, { ...target, fileId: "/s/a.cjs", character: text.indexOf("area") }, "zone"), /exported with "exports\.area = …" in a\.cjs.*Nothing was changed/, text);
  }
  for (const [file, text] of [["/s/a.cjs", "exports.area(1)"], ["/s/a.cjs", "exports.area == 1"], ["/s/a.cjs", "my.exports.area = 1"], ["/s/a.cjs", "exports.other = area"], ["/s/a.ts", "exports.area = 1"]]) {
    const l = lab1(file, text);
    assert.equal((await planRename(l.host, { ...target, fileId: file, character: text.indexOf("area") }, "zone")).files.length, 2, text);
  }
});

test("exports.name = is recognised over several lines and around comments, and nothing else is", async () => {
  /** What a rename of the first "area" is told, in a file of several lines. */
  const ask = async (text) => {
    const l = lab({ "/s/a.cjs": text }, {});
    const at = (offset) => { const before = text.slice(0, offset).split("\n"); return { line: before.length - 1, character: before.at(-1).length }; };
    const offset = ({ line, character }) => { const lines = text.split("\n"); return line >= lines.length ? text.length : Math.min(text.length, lines.slice(0, line).reduce((n, one) => n + one.length + 1, 0) + character); };
    const start = text.indexOf("area"), range = { start: at(start), end: at(start + 4) };
    l.host.textAt = (_file, { start, end }) => text.slice(offset(start), offset(end));
    l.host.ask = async () => ({ ticket: 1, notes: [], files: [{ path: "/s/a.cjs", name: "a.cjs", count: 1, tab: "/s/a.cjs", edits: [{ range, newText: "zone" }], hash: "", hasNewName: false }] });
    return planRename(l.host, { ...target, fileId: "/s/a.cjs", ...range.start }, "zone").then(() => "renamed", (error) => error.message);
  };
  for (const text of ["exports\n  .area = (n) => n * 4;", "exports.area /* the main one */ = (n) => n * 4;", "exports.area\n  = (n) => n * 4;",
    "exports.\n  area = 1;", "module\n  .exports\n  .area = 1;", "exports // one\n  .area // two\n  /* three\n  four **/ = 1;", "x();\r\nexports\r\n  .area = 1;"]) {
    assert.match(await ask(text), /exported with "exports\.area = …" in a\.cjs.*Nothing was changed/, text);
  }
  for (const text of ["exports\n  .area(1);", "exports.area\n  == 1;", "exports.area /* = */ (1);", "exports.area // = 1\n  ;", "my\n  .exports\n  .area = 1;", "exports.other = 1;\narea = 1;", "exports; /* . */ area = 1;", "let area\n  = 1;"]) {
    assert.equal(await ask(text), "renamed", text);
  }
});

test("a tab reloaded under the dialog, so that the name has moved, is refused before the server is asked", async () => {
  const l = lab();
  l.host.settle = async () => { l.set("/s/a.ts", "// theirs, area"); };
  await assert.rejects(planRename(l.host, target, "zone"), /a\.ts has changed, and "area" is no longer where you pressed F2/);
  assert.deepEqual(l.log, []);
  const at = lab({ "/s/a.ts": "of(area)" });
  for (const character of [3, 5, 7]) assert.equal((await planRename(at.host, { ...target, character }, "zone")).files.length, 2, "the cursor anywhere on the name");
});
