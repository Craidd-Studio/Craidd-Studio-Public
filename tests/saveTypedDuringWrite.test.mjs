import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

// Runs the real solution store against real files in a temporary directory.
// `overwrite_file` waits on a hook before it writes, so a test can type into
// the tab while the write promise is still pending.
const url = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const zustand = import.meta.resolve("zustand");
const mockName = "__craiddSaveTypedDuringWriteTest";
const g = globalThis[mockName] = { duringWrite: null };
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
  const g = globalThis.${mockName};
  if (command === "read_file") return readFile(args.path, "utf8");
  if (command === "overwrite_file") {
    const pending = writeFile(args.path, args.content);
    if (g.duringWrite) { const hook = g.duringWrite; g.duringWrite = null; await hook(args); }
    return pending;
  }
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
const { useSolution } = await import(solutionURL);

const OPENED = "fn main() { println!(\"opened\"); }\n";
const SAVED = "fn main() { println!(\"saved\"); }\n";
const TYPED = "fn main() { println!(\"typed during the write\"); }\n";

async function world() {
  const root = await mkdtemp(join(tmpdir(), "craidd-save-typed-"));
  const file = join(root, "main.rs");
  await writeFile(file, OPENED);
  useSolution.setState({ tabs: [], activeFileId: null, pendingSave: null, rootPath: root, solution: null });
  await useSolution.getState().openFile(file, "main.rs");
  useSolution.getState().updateTabContent(file, SAVED);
  return { root, file, cleanup: () => rm(root, { recursive: true, force: true }) };
}

const tabOf = (fileId) => useSolution.getState().tabs.find((t) => t.fileId === fileId);
const typeDuringWrite = (fileId, text) => {
  g.duringWrite = async (args) => {
    assert.equal(args.content, SAVED, "the write carries the text from when the save started");
    useSolution.getState().updateTabContent(fileId, text);
  };
};

test("Save: an edit typed while the write is pending keeps the tab dirty and is not lost", async () => {
  const w = await world();
  try {
    typeDuringWrite(w.file, TYPED);
    assert.equal(await useSolution.getState().saveFile(w.file), "saved");
    assert.equal(g.duringWrite, null, "the edit landed during the write");

    const tab = tabOf(w.file);
    assert.equal(await readFile(w.file, "utf8"), SAVED, "the disk holds what was written");
    assert.equal(tab.content, TYPED, "the typed text stays in the buffer");
    assert.equal(tab.originalContent, SAVED, "only the written text is recorded as saved");
    assert.equal(tab.dirty, true, "the tab stays dirty, so closing still prompts");
    assert.equal(tab.diskState, "inSync");
    assert.equal(tab.diskIdentity.size, (await stat(w.file)).size);

    // The next save writes the typed text with no false conflict, and then the tab is clean.
    assert.equal(await useSolution.getState().saveFile(w.file), "saved");
    assert.equal(await readFile(w.file, "utf8"), TYPED);
    assert.equal(tabOf(w.file).dirty, false);
    assert.equal(tabOf(w.file).originalContent, TYPED);
  } finally { await w.cleanup(); }
});

test("Save: with no edit during the write the tab ends clean", async () => {
  const w = await world();
  try {
    assert.equal(await useSolution.getState().saveFile(w.file), "saved");
    assert.equal(tabOf(w.file).dirty, false);
    assert.equal(tabOf(w.file).originalContent, SAVED);
  } finally { await w.cleanup(); }
});

test("Save As: an edit typed while the write is pending keeps the new tab dirty and is not lost", async () => {
  const w = await world();
  const target = join(w.root, "copy.rs");
  try {
    typeDuringWrite(w.file, TYPED);
    await useSolution.getState().saveFileAs(w.file, target);
    assert.equal(g.duringWrite, null, "the edit landed during the write");

    assert.equal(tabOf(w.file), undefined, "the tab moved to the new path");
    const tab = tabOf(target);
    assert.equal(await readFile(target, "utf8"), SAVED, "the new file holds what was written");
    assert.equal(tab.content, TYPED, "the typed text stays in the buffer");
    assert.equal(tab.originalContent, SAVED, "only the written text is recorded as saved");
    assert.equal(tab.dirty, true, "the tab stays dirty, so closing still prompts");

    assert.equal(await useSolution.getState().saveFile(target), "saved");
    assert.equal(await readFile(target, "utf8"), TYPED);
    assert.equal(tabOf(target).dirty, false);
  } finally { await w.cleanup(); }
});

test("Save As: with no edit during the write the new tab ends clean", async () => {
  const w = await world();
  const target = join(w.root, "copy.rs");
  try {
    await useSolution.getState().saveFileAs(w.file, target);
    assert.equal(tabOf(target).dirty, false);
    assert.equal(tabOf(target).originalContent, SAVED);
  } finally { await w.cleanup(); }
});

test("Save As onto a path already open in another tab is refused and changes neither tab nor the disk", async () => {
  const w = await world();
  const other = join(w.root, "other.rs");
  try {
    await writeFile(other, OPENED);
    await useSolution.getState().openFile(other, "other.rs");
    const before = useSolution.getState().tabs.map((t) => ({ ...t }));
    await assert.rejects(useSolution.getState().saveFileAs(w.file, other), /already open in another tab/);
    assert.deepEqual(useSolution.getState().tabs, before, "both tabs keep their paths, text and state");
    assert.equal(await readFile(other, "utf8"), OPENED, "the open destination is not overwritten");
  } finally { await w.cleanup(); }
});
