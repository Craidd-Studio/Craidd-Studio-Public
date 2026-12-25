import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

// The real solution store against real files in a temporary directory, as in
// saveConflictIdentity.test.mjs; the editor side runs the real
// editorModelSync with stand-in models.
const url = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const zustand = import.meta.resolve("zustand");
const mockName = "__craiddExternalReloadTest";
globalThis[mockName] = {};
Error.stackTraceLimit = 0;
globalThis.window = { dispatchEvent() {}, setTimeout, clearTimeout };

async function load(relative, replacements) {
  const source = await readFile(new URL(relative, import.meta.url), "utf8");
  let { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  for (const [name, target] of Object.entries(replacements)) outputText = outputText.replaceAll(JSON.stringify(name), JSON.stringify(target));
  return url(outputText);
}

const core = url(`import { readFile, stat, writeFile } from "node:fs/promises";
export async function invoke(command, args) {
  globalThis.__calls?.push(command);
  if (command === "read_file" && globalThis.__onRead) await globalThis.__onRead(args.path);
  if (command === "read_file") return readFile(args.path, "utf8");
  if (command === "overwrite_file") return writeFile(args.path, args.content);
  if (command === "stat_files") return Promise.all(args.paths.map(async (path) => {
    try { const s = await stat(path); return { path, exists: true, readable: true, mtimeMs: Math.floor(s.mtimeMs), size: s.size }; }
    catch { return { path, exists: false, readable: false, mtimeMs: 0, size: 0 }; }
  }));
  return null;
}`);
const buildStub = url("export function seedMainChoices() {} export function syncMainChoices() {}");
const identity = await load("../src/lib/diskIdentity.ts", {});
const languages = await load("../src/lib/languages.ts", {});
const types = await load("../src/types/project.ts", {});
const solutionURL = await load("../src/store/solutionStore.ts", {
  zustand, "../types/project": types, "./buildStore": buildStub, "../lib/languages": languages, "../lib/diskIdentity": identity, "@tauri-apps/api/core": core,
});
const syncURL = await load("../src/lib/editorModelSync.ts", {});
const routingURL = await load("../src/lib/editorRouting.ts", { "../store/solutionStore": solutionURL, "../types/project": types });
const { useSolution } = await import(solutionURL);
const { attachEditorSync, changedLines, followStore } = await import(syncURL);
const { watchOutsideEdits } = await import(await load("../src/lib/outsideEdits.ts", {}));
const { editorRouting } = await import(routingURL);

const OLD = "pub fn ok(x: u32, y: u32) -> u32 { x + y }\n";
const NEW = "pub fn ok(x: u32) -> u32 { x }\n";
const SAME_SIZE = OLD.replace("x + y", "y + x");

/** Whole-second time, which node's Date round trip keeps exactly (the backend reports whole milliseconds). */
async function pin(file, offset = -60_000) {
  const time = new Date(Math.floor(Date.now() / 1000) * 1000 + offset);
  await utimes(file, time, time);
  return time;
}

/** util.rs and main.rs open, main.rs active; util.rs is a clean background tab. */
async function world() {
  const root = await mkdtemp(join(tmpdir(), "craidd-reload-"));
  const util = join(root, "util.rs");
  const main = join(root, "main.rs");
  await writeFile(util, OLD);
  await writeFile(main, "mod util;\nfn main() { util::ok(1, 2); }\n");
  const time = await pin(util);
  await pin(main);
  useSolution.setState({ tabs: [], activeFileId: null, pendingSave: null, rootPath: root });
  await useSolution.getState().openFile(util, "util.rs");
  await useSolution.getState().openFile(main, "main.rs");
  return { util, main, time, cleanup: () => rm(root, { recursive: true, force: true }) };
}
const tab = (fileId) => useSolution.getState().tabs.find((t) => t.fileId === fileId);
const focus = () => useSolution.getState().refreshDiskStates();   // AppShell's window-focus handler
async function activate(fileId) {
  useSolution.getState().setActiveFile(fileId);                   // fires refreshDiskStateFor
  for (let i = 0; i < 20 && tab(fileId).content !== (await readFile(fileId, "utf8")); i += 1) await new Promise((r) => setTimeout(r, 5));
}

test("focus reloads a clean tab changed on disk", async () => {
  const w = await world();
  try {
    await writeFile(w.util, NEW);
    await focus();
    assert.equal(tab(w.util).content, NEW);
    assert.equal(tab(w.util).originalContent, NEW);
    assert.equal(tab(w.util).dirty, false);
    assert.equal(tab(w.util).diskState, "inSync");
    assert.equal(tab(w.main).content, "mod util;\nfn main() { util::ok(1, 2); }\n", "an unchanged tab is left alone");
  } finally { await w.cleanup(); }
});

test("focus reloads a clean tab whose change kept the modification time and size", async () => {
  const w = await world();
  try {
    await writeFile(w.util, SAME_SIZE);
    await utimes(w.util, w.time, w.time);
    await focus();
    assert.equal(tab(w.util).content, SAME_SIZE);
    assert.equal(tab(w.util).diskState, "inSync");
  } finally { await w.cleanup(); }
});

test("activation reloads a clean tab changed on disk, including one that kept the modification time", async () => {
  const w = await world();
  try {
    await writeFile(w.util, NEW);
    await utimes(w.util, w.time, w.time);
    await activate(w.util);
    assert.equal(tab(w.util).content, NEW);
    assert.equal(tab(w.util).diskState, "inSync");
    await writeFile(w.util, SAME_SIZE.replace("y + x", "x * y"));
    await utimes(w.util, w.time, w.time);
    useSolution.getState().setActiveFile(w.main);
    await activate(w.util);
    assert.equal(tab(w.util).content, SAME_SIZE.replace("y + x", "x * y"));
  } finally { await w.cleanup(); }
});

test("a tab with unsaved edits is never reloaded: it keeps its buffer, is marked changed, and Save still conflicts", async () => {
  const w = await world();
  try {
    useSolution.getState().updateTabContent(w.util, OLD + "// mine\n");
    await writeFile(w.util, NEW);
    await focus();
    assert.equal(tab(w.util).content, OLD + "// mine\n");
    assert.equal(tab(w.util).dirty, true);
    assert.equal(tab(w.util).diskState, "newer");
    await activate(w.util).catch(() => {});
    assert.equal(tab(w.util).content, OLD + "// mine\n");
    assert.equal(await useSolution.getState().saveFile(w.util), "conflict");
    assert.equal(await readFile(w.util, "utf8"), NEW);
  } finally { await w.cleanup(); }
});

test("a disk restored to the tab's text clears the changed-on-disk dot", async () => {
  const w = await world();
  try {
    useSolution.getState().updateTabContent(w.util, OLD + "// mine\n");
    await writeFile(w.util, NEW);
    await focus();
    assert.equal(tab(w.util).diskState, "newer");
    await writeFile(w.util, OLD);          // restored, with a new modification time
    await pin(w.util, -5_000);
    await focus();
    assert.equal(tab(w.util).diskState, "inSync", "focus clears it");
    assert.equal(tab(w.util).content, OLD + "// mine\n", "the unsaved buffer is kept");
    await writeFile(w.util, NEW);
    await focus();
    await writeFile(w.util, OLD);
    await pin(w.util, -9_000);
    await useSolution.getState().refreshDiskStateFor(w.util);
    assert.equal(tab(w.util).diskState, "inSync", "activation clears it too");
    assert.equal(await useSolution.getState().saveFile(w.util), "saved", "the restored copy is what the tab last synced");
  } finally { await w.cleanup(); }
});

/** Stand-in Monaco models: the uri is the path, as `Uri.parse(path).toString()` gives for these paths here. */
function fakeMonaco() {
  const listeners = [];
  const models = [];
  const model = (fileId, text) => {
    const m = { uri: { toString: () => fileId }, text, edits: 0, disposed: false,
      getValue: () => m.text, isDisposed: () => m.disposed, setValue(v) { m.text = v; m.fire(); },
      getFullModelRange: () => "all", pushEditOperations(_, edits) { m.edits += 1; m.text = edits[0].text; m.fire(); },
      onDidChangeContent(fn) { m.listeners.push(fn); }, listeners: [], fire() { for (const fn of m.listeners) fn(); } };
    models.push(m);
    for (const fn of listeners) fn(m);
    return m;
  };
  const monaco = { Uri: { parse: (path) => ({ toString: () => path }) },
    editor: { getModels: () => models, onDidCreateModel: (fn) => { listeners.push(fn); return { dispose() {} }; },
      onDidCreateEditor: () => ({ dispose() {} }) } };
  return { monaco, model };
}

test("a reload reaches the tab's existing editor model as one edit, background tabs included", async () => {
  const w = await world();
  try {
    const { monaco, model } = fakeMonaco();
    const utilModel = model(w.util, OLD);
    const mainModel = model(w.main, tab(w.main).content);
    attachEditorSync(monaco, editorRouting(monaco));
    const changes = [];
    utilModel.onDidChangeContent(() => changes.push(utilModel.getValue()));   // what the LSP bridge listens to
    await writeFile(w.util, NEW);
    await focus();
    assert.equal(utilModel.getValue(), NEW, "the background model follows the reload");
    assert.equal(utilModel.edits, 1, "as one undoable edit, not setValue");
    assert.deepEqual(changes, [NEW], "change listeners see it once");
    assert.equal(mainModel.edits, 0);
    // Typing is routed model → store first, so the follow finds nothing to apply.
    mainModel.text = "typed"; mainModel.fire();
    assert.equal(tab(w.main).content, "typed");
    assert.equal(mainModel.edits, 0);
  } finally { await w.cleanup(); }
});

test("a byte-order mark stays out of the editor and is written back by every save; a file without one never gains it", async () => {
  const w = await world();
  const MARK = "\uFEFF", store = useSolution.getState, disk = (path) => readFile(path, "utf8");
  try {
    await writeFile(w.util, MARK + OLD);
    await focus();                                                    // the reload path
    const { monaco, model } = fakeMonaco();
    // As Monaco does: text given to a new model loses its mark, text put in by an edit does not.
    const make = (file) => model(file, tab(file).content.replace(/^\uFEFF/, ""));
    attachEditorSync(monaco, editorRouting(monaco));
    const type = (m, text) => { m.text = text; m.fire(); };
    const util = make(w.util), main = make(w.main);
    assert.equal(tab(w.util).content, util.getValue(), "the tab and its editor hold the same text");
    type(util, "x" + OLD);
    assert.equal(await store().saveFile(w.util), "saved");
    assert.equal(await disk(w.util), MARK + "x" + OLD, "typed at the very start");
    assert.equal(tab(w.util).dirty, false);
    assert.equal(await store().saveFile(w.util), "saved", "the mark is part of what the tab last synced");

    store().closeTab(w.util);                                         // the open path
    await store().openFile(w.util, "util.rs");
    assert.equal(tab(w.util).content, "x" + OLD);
    store().updateTabContent(w.util, NEW);
    await store().saveFile(w.util);
    assert.equal(await disk(w.util), MARK + NEW);
    await store().reloadTabFromDisk(w.util);
    assert.equal(tab(w.util).content, NEW);
    const copy = w.util.replace("util.rs", "copy.rs");
    await store().saveFileAs(w.util, copy).catch(() => {});           // the stubs end it after the write
    assert.equal(await disk(copy), MARK + NEW, "Save As keeps it");

    type(main, "typed");
    await store().saveFile(w.main);
    assert.equal(await disk(w.main), "typed", "no mark appears");
    await writeFile(w.main, MARK + "typed");                          // another program adds only a mark
    await focus();
    assert.deepEqual([tab(w.main).content, main.edits], ["typed", 0]);
    type(main, "again");
    await store().saveFile(w.main);
    assert.equal(await disk(w.main), MARK + "again");
  } finally { await w.cleanup(); }
});

test("followStore skips read-only tabs, disposed models and tabs whose content did not change", () => {
  const tabs = [{ fileId: "/a.rs", content: "new" }, { fileId: "/b.rs", content: "store", readOnly: true }, { fileId: "/c.rs", content: "new" }];
  const deps = { tabs: () => tabs, uriOf: (id) => id, update() {} };
  const m = (id, text) => ({ uri: { toString: () => id }, text, getValue() { return this.text; }, isDisposed: () => false,
    setValue(v) { this.text = v; } });
  const a = m("/a.rs", "old"), b = m("/b.rs", "diverged"), c = m("/c.rs", "old"), gone = { ...m("/a.rs", "old"), isDisposed: () => true };
  assert.equal(followStore([a, b, c, gone], deps, ["/a.rs", "/b.rs"]), 1);
  assert.equal(a.text, "new");
  assert.equal(b.text, "diverged", "read-only reverts are routeModelChange's job");
  assert.equal(c.text, "old", "not in the changed set");
});

// ---- The regular check while the window keeps focus (CJB 59642eb4) ----

const check = () => useSolution.getState().refreshDiskStates({ settled: true });   // AppShell's timer
const checks = async (n = 2) => { for (let i = 0; i < n; i += 1) await check(); };
/** The commands the store sent while `work` ran. */
async function calls(work) {
  globalThis.__calls = [];
  try { await work(); return globalThis.__calls; } finally { globalThis.__calls = undefined; }
}

test("the regular check reloads a clean tab once two checks agree, and says so", async () => {
  const w = await world();
  const sent = [];
  globalThis.window.dispatchEvent = (event) => sent.push(event.type);
  try {
    await checks();
    assert.deepEqual(sent, []);
    await writeFile(w.util, NEW);
    await check();
    assert.equal(tab(w.util).content, OLD, "it may still be being written");
    await check();
    assert.equal(tab(w.util).content, NEW);
    assert.deepEqual([tab(w.util).dirty, tab(w.util).diskState], [false, "inSync"]);
    await checks(3);
    assert.deepEqual(sent, ["craidd:outside-edit"]);
  } finally { globalThis.window.dispatchEvent = () => {}; await w.cleanup(); }
});

test("a check with nothing changed is one call for all files, reads none and leaves the store alone", async () => {
  const w = await world();
  try {
    const before = useSolution.getState().tabs;
    assert.deepEqual(await calls(() => checks(3)), ["stat_files", "stat_files", "stat_files"]);
    assert.equal(useSolution.getState().tabs, before);
  } finally { await w.cleanup(); }
});

test("the regular check never touches unsaved edits: it marks the tab once, and reloads it only after an undo", async () => {
  const w = await world();
  try {
    useSolution.getState().updateTabContent(w.util, OLD + "// mine\n");
    await writeFile(w.util, NEW);
    await checks();
    assert.deepEqual([tab(w.util).content, tab(w.util).dirty, tab(w.util).diskState], [OLD + "// mine\n", true, "newer"]);
    assert.deepEqual(await calls(() => checks(3)), ["stat_files", "stat_files", "stat_files"], "it is not read again and again");
    assert.equal(await useSolution.getState().saveFile(w.util), "conflict");
    useSolution.getState().updateTabContent(w.util, OLD);
    await checks();
    assert.deepEqual([tab(w.util).content, tab(w.util).diskState], [NEW, "inSync"]);
  } finally { await w.cleanup(); }
});

test("an edit typed while the changed file is being read is kept", async () => {
  const w = await world();
  try {
    await writeFile(w.util, NEW);
    await check();
    globalThis.__onRead = () => { globalThis.__onRead = undefined; useSolution.getState().updateTabContent(w.util, "typed"); };
    await check();
    assert.deepEqual([tab(w.util).content, tab(w.util).dirty, tab(w.util).diskState], ["typed", true, "newer"]);
  } finally { globalThis.__onRead = undefined; await w.cleanup(); }
});

test("Craidd's own saves are not outside edits, even when a check runs in the middle of one", async () => {
  const w = await world();
  const sent = [];
  globalThis.window.dispatchEvent = (event) => sent.push(event.type);
  try {
    for (let i = 0; i < 20; i += 1) {
      useSolution.getState().updateTabContent(w.util, `${OLD}// ${i}\n`);
      const saving = useSolution.getState().saveFile(w.util);
      await checks(3);
      assert.equal(await saving, "saved");
      await checks();
      assert.deepEqual([tab(w.util).content, tab(w.util).dirty, tab(w.util).diskState], [`${OLD}// ${i}\n`, false, "inSync"]);
    }
    assert.equal(await readFile(w.util, "utf8"), `${OLD}// 19\n`);
    assert.ok(!sent.includes("craidd:outside-edit"), "no save was reported as an outside edit");
  } finally { globalThis.window.dispatchEvent = () => {}; await w.cleanup(); }
});

test("a deleted, emptied, unreadable or half-written file never empties its tab, and the finished file is loaded", async () => {
  const w = await world();
  try {
    await rm(w.util);
    await checks(3);
    assert.deepEqual([tab(w.util).content, tab(w.util).diskState], [OLD, "deleted"]);
    await writeFile(w.util, "");                                      // truncated, and the writer is slow
    await checks(3);
    assert.deepEqual([tab(w.util).content, tab(w.util).dirty, tab(w.util).diskState], [OLD, false, "newer"]);
    await writeFile(w.util, NEW.slice(0, 9));
    await check();
    await writeFile(w.util, NEW.slice(0, 20));
    await check();
    assert.equal(tab(w.util).content, OLD, "it changed between two checks");
    await writeFile(w.util, NEW);
    globalThis.__onRead = () => { throw new Error("Permission denied"); };
    await checks(3);
    assert.deepEqual([tab(w.util).content, tab(w.util).diskState], [OLD, "newer"]);
    globalThis.__onRead = undefined;
    await check();
    assert.deepEqual([tab(w.util).content, tab(w.util).diskState], [NEW, "inSync"]);
    await writeFile(w.util, OLD);
    await check();
    globalThis.__onRead = async () => { globalThis.__onRead = undefined; await writeFile(w.util, ""); };   // rewritten as it is read
    await check();
    assert.equal(tab(w.util).content, NEW, "what was read is not trusted");
  } finally { globalThis.__onRead = undefined; await w.cleanup(); }
});

test("checks never overlap, wait while the window is hidden, survive a failure and stop", async () => {
  let running = 0, most = 0, count = 0, visible = true;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const stop = watchOutsideEdits(async () => {
    running += 1; most = Math.max(most, running); count += 1;
    await pause(15); running -= 1;
    if (count === 1) throw new Error("the disk went away");
  }, () => visible, 2);
  await pause(120);
  assert.ok(count >= 2, "it goes on after a failure");
  assert.equal(most, 1);
  visible = false; await pause(30);
  const hidden = count; await pause(60);
  assert.equal(count, hidden, "a hidden window is not checked");
  visible = true; await pause(60);
  assert.ok(count > hidden);
  stop(); await pause(30);
  const stopped = count; await pause(40);
  assert.equal(count, stopped);
});

test("only the lines that differ are replaced", () => {
  const apply = (a, b) => { const { start, end, text } = changedLines(a, b); assert.equal(a.slice(0, start) + text + a.slice(end), b); return [a.slice(start, end), text]; };
  assert.deepEqual(apply("a\nb\nc\n", "a\nX\nc\n"), ["b\n", "X\n"]);
  assert.deepEqual(apply("a\nb\n", "a\nX\nb\n"), ["", "X\n"], "an added line replaces nothing");
  assert.deepEqual(apply("a\nX\nb\n", "a\nb\n"), ["X\n", ""]);
  assert.deepEqual(apply("a\n", "a\nb\n"), ["", "b\n"]);
  assert.deepEqual(apply("b\n", "\nb\n"), ["", "\n"]);
  for (const [a, b] of [["", "x"], ["x", ""], ["x", "xx"], ["xx", "x"], ["\n", "\n\n"], ["\n\n", "\n"], ["a\r\nb", "a\r\nc\r\nb"], ["ab\nab\nab", "ab\nab"], ["same", "same"]]) apply(a, b);
});
