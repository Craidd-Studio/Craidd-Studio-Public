import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

// Runs the real solution and build stores against real files in a temporary
// directory: `read_file`, `stat_files` and `overwrite_file` are node's own
// file calls, with the backend's millisecond modification times.
const url = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const zustand = import.meta.resolve("zustand");
const mockName = "__craiddSaveConflictTest";
const g = globalThis[mockName] = { calls: [] };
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
  globalThis.${mockName}.calls.push(command);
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
const solutionURL = await load("../src/store/solutionStore.ts", {
  zustand, "./buildStore": buildStub, "../lib/languages": languages, "../lib/diskIdentity": identity, "@tauri-apps/api/core": core,
});
const outputPresentation = await load("../src/lib/outputPresentation.ts", {});
const buildDiagnostics = await load("../src/lib/buildDiagnostics.ts", { "./outputPresentation.ts": outputPresentation });
const buildURL = await load("../src/store/buildStore.ts", {
  zustand, "./solutionStore": solutionURL, "../lib/buildDiagnostics": buildDiagnostics, "../lib/outputPresentation": outputPresentation,
  "@tauri-apps/api/core": core,
});
const { useSolution } = await import(solutionURL);
const { useBuild } = await import(buildURL);

const OPENED = "fn main() { println!(\"opened\"); }\n";
const BUFFER = "fn main() { println!(\"edited in Craidd\"); }\n";
const EXTERNAL = "fn main() { println!(\"external\"); }\n";   // same length as OPENED

/** Set a whole-second modification time, which node's Date round trip keeps exactly; returns it. */
async function pin(file) {
  const time = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  await utimes(file, time, time);
  return time;
}

/** A workspace with main.rs open in a tab, then edited in the buffer. */
async function world() {
  const root = await mkdtemp(join(tmpdir(), "craidd-save-"));
  const file = join(root, "main.rs");
  await writeFile(file, OPENED);
  await pin(file);
  useSolution.setState({ tabs: [], activeFileId: null, pendingSave: null, rootPath: root,
    solution: { name: "fx", projects: [], configs: [], inferredConfigs: [{ name: "Run fx", kind: "run", target: ".", command: "true" }] } });
  useBuild.setState({ status: "idle", activeId: null, output: "", mainChoices: { build: null, run: "Run fx", debug: null } });
  await useSolution.getState().openFile(file, "main.rs");
  useSolution.getState().updateTabContent(file, BUFFER);
  return { root, file, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** Another program writes `text`, then sets the modification time (cp -p, rsync -t, touch -r, archive extraction). */
async function externalWrite(file, text, mtime) {
  await writeFile(file, text);
  if (mtime) await utimes(file, mtime, mtime);
}
const save = (file) => useSolution.getState().saveFile(file);
async function run() { await useBuild.getState().start("run"); return useBuild.getState(); }

for (const [label, act] of [["Save", (w) => save(w.file)], ["Run", () => run()]]) {
  test(`${label}: an external write that keeps the modification time is a conflict, and the disk copy survives`, async () => {
    const w = await world();
    try {
      const kept = (await stat(w.file)).mtime;
      await externalWrite(w.file, EXTERNAL, kept);
      assert.equal(Math.floor((await stat(w.file)).mtimeMs), Math.floor(kept.getTime()), "the time really is unchanged");
      const result = await act(w);
      if (label === "Save") assert.equal(result, "conflict");
      else {
        assert.equal(result.status, "failed");
        assert.match(result.output, /^Disk conflict: main\.rs/);
        assert.deepEqual(useSolution.getState().pendingSave, { fileId: w.file, kind: "newer" }, "the existing conflict dialog opens");
      }
      assert.equal(await readFile(w.file, "utf8"), EXTERNAL, "nothing was overwritten");
      assert.equal(useSolution.getState().tabs[0].dirty, true);
    } finally { await w.cleanup(); }
  });

  test(`${label}: an external write that lowers the modification time is a conflict`, async () => {
    const w = await world();
    try {
      await externalWrite(w.file, EXTERNAL, new Date(Date.now() - 3_600_000));
      const result = await act(w);
      assert.equal(label === "Save" ? result : result.status, label === "Save" ? "conflict" : "failed");
      assert.equal(await readFile(w.file, "utf8"), EXTERNAL);
    } finally { await w.cleanup(); }
  });

  test(`${label}: a plain external write is still a conflict`, async () => {
    const w = await world();
    try {
      await externalWrite(w.file, EXTERNAL + "// longer\n");
      const result = await act(w);
      assert.equal(label === "Save" ? result : result.status, label === "Save" ? "conflict" : "failed");
      assert.equal(await readFile(w.file, "utf8"), EXTERNAL + "// longer\n");
    } finally { await w.cleanup(); }
  });

  test(`${label}: an unchanged file saves without a conflict`, async () => {
    const w = await world();
    try {
      const result = await act(w);
      if (label === "Save") assert.equal(result, "saved");
      else assert.doesNotMatch(result.output, /Disk conflict|Could not save/);
      assert.equal(await readFile(w.file, "utf8"), BUFFER);
      const tab = useSolution.getState().tabs[0];
      assert.equal(tab.dirty, false);
      // The recorded identity is what was written: a second save is not a conflict either.
      useSolution.getState().updateTabContent(w.file, BUFFER + "// again\n");
      assert.equal(await save(w.file), "saved");
    } finally { await w.cleanup(); }
  });
}

test("Force still overwrites after the conflict (the dialog's Overwrite path)", async () => {
  const w = await world();
  try {
    await externalWrite(w.file, EXTERNAL, (await stat(w.file)).mtime);
    assert.equal(await save(w.file), "conflict");
    assert.equal(await useSolution.getState().saveFile(w.file, true), "saved");
    assert.equal(await readFile(w.file, "utf8"), BUFFER);
  } finally { await w.cleanup(); }
});

test("a clean tab changed on disk with its time kept is reloaded before Run", async () => {
  const w = await world();
  try {
    assert.equal(await save(w.file), "saved");
    await externalWrite(w.file, EXTERNAL + "/* same time */\n", (await stat(w.file)).mtime);
    await useSolution.getState().refreshDiskStates();
    assert.equal(useSolution.getState().tabs[0].diskState, "newer", "the size differs, so even the cheap check sees it");
    await writeFile(w.file, BUFFER);  // back to what the tab holds
    const same = await pin(w.file);
    await useSolution.getState().reloadTabFromDisk(w.file);
    await externalWrite(w.file, BUFFER.replace("Craidd", "elsewh"), same);  // same size, same time
    await useSolution.getState().refreshDiskStates();
    assert.equal(useSolution.getState().tabs[0].diskState, "inSync", "a stat-only refresh cannot see it");
    await run();
    assert.equal(useSolution.getState().tabs[0].content, BUFFER.replace("Craidd", "elsewh"), "Run's content check reloaded it");
  } finally { await w.cleanup(); }
});

test("a read-only navigation target is never disk-checked by the refresh", async () => {
  const w = await world();
  try {
    useSolution.getState().revealReadOnly("/ext/map.rs", "pub struct HashMap;", 1, 1);
    await useSolution.getState().refreshDiskStates({ verifyContent: true });
    const tab = useSolution.getState().tabs.find((t) => t.fileId === "/ext/map.rs");
    assert.equal(tab.diskState, "inSync");
    assert.equal(tab.diskIdentity, null);
  } finally { await w.cleanup(); }
});
