import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Runs the real bridge, store and status bar; only Tauri IPC and the
// unrelated stores are replaced. Each `fresh()` is a new module instance,
// so the bridge's module state does not leak between tests.
const url = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const zustand = import.meta.resolve("zustand");
const mockName = "__craiddLspSessionViewTest";
const g = globalThis[mockName] = {};
Error.stackTraceLimit = 0;
globalThis.window = {
  setTimeout, clearTimeout, setInterval, addEventListener(name, run) { (g.listeners ??= {})[name] = run; }, dispatchEvent() {},
  requestIdleCallback: (run) => { queueMicrotask(() => run({ didTimeout: false })); return 0; }, cancelIdleCallback() {},
};

let instance = 0;
async function load(relative, replacements) {
  const source = await readFile(new URL(relative, import.meta.url), "utf8");
  let { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
  } });
  const runtime = { react: import.meta.resolve("react"), "react/jsx-runtime": import.meta.resolve("react/jsx-runtime") };
  for (const [name, target] of Object.entries({ ...runtime, ...replacements })) outputText = outputText.replaceAll(JSON.stringify(name), JSON.stringify(target));
  return url(`${outputText}\n// instance ${instance}`);
}

const core = url(`export class Channel { constructor(){ globalThis.${mockName}.channel=this; } }
export async function invoke(command,args) { return globalThis.${mockName}.invoke(command,args); }`);
const FILE = "/lab/fx/src/main.rs";
const solution = url(`import {create} from ${JSON.stringify(zustand)};
export const useSolution=create(()=>({solution:{name:'fx'},clnPath:'/lab/fx/fx.cln',rootPath:'/lab/fx',
  tabs:[{kind:"file",id:${JSON.stringify(FILE)},fileId:${JSON.stringify(FILE)},name:'main.rs',language:'rust',content:'fn main() {}',originalContent:'fn main() {}'}],
  activeFileId:${JSON.stringify(FILE)}}));`);
// One per bridge instance, as for the build store below: each instance subscribes to it.
const splitFor = (n) => url(`// instance ${n}\nimport {create} from ${JSON.stringify(zustand)}; export const useSplit=create(()=>({sideFileId:null}));`);
// Server rendering reads a store's initial-state snapshot; this `create` makes it the live state.
const liveZustand = url(`import {createStore} from ${JSON.stringify(import.meta.resolve("zustand/vanilla"))};
import {useStore} from ${JSON.stringify(zustand)};
export function create(init){ const api=createStore(init); api.getInitialState=api.getState;
  return Object.assign((selector)=>useStore(api,selector), api); }`);
const prefs = url(`import {create} from ${JSON.stringify(zustand)}; export const usePreferences=create(()=>({wordWrap:false,fontSize:13}));`);
// One build store per bridge instance: each instance subscribes to it, and a shared one would wake every earlier instance.
const buildFor = (n) => url(`// instance ${n}\nimport {create} from ${JSON.stringify(zustand)}; export const useBuild=create(()=>({problems:[],mainChoices:{build:null,run:null,debug:null},selectedProfileName:null}));
export function resolveSpec(){ return null; }`);
const build = buildFor(0);

async function fresh() {
  instance += 1;
  const protocol = await load("../src/lib/lsp/protocol.ts", {});
  const documents = await load("../src/lib/lsp/documents.ts", { "./protocol.ts": protocol });
  const diagnostics = await load("../src/lib/lsp/diagnostics.ts", { "./protocol.ts": protocol });
  const pulls = await load("../src/lib/lsp/pulls.ts", {});
  const metrics = await load("../src/lib/lsp/metrics.ts", {});
  const launch = await load("../src/lib/lsp/launch.ts", {});
  const requests = await load("../src/lib/lsp/requests.ts", {});
  const providersMod = await load("../src/lib/lsp/providers.ts", {});
  const symbols = await load("../src/lib/lsp/symbols.ts", { "./protocol.ts": protocol });
  const navigation = await load("../src/lib/lsp/navigation.ts", { "./protocol.ts": protocol });
  const completion = await load("../src/lib/lsp/completion.ts", { "./protocol.ts": protocol });
  const completionAccept = await load("../src/lib/lsp/completionAccept.ts", { "./completion.ts": completion });
  const codeActions = await load("../src/lib/lsp/codeActions.ts", { "./protocol.ts": protocol });
  const hover = await load("../src/lib/lsp/hover.ts", { "./protocol.ts": protocol });
  const rename = await load("../src/lib/lsp/rename.ts", {});
  const renameStore = await load("../src/store/renameStore.ts", { zustand: liveZustand });
  const languages = await load("../src/lib/languages.ts", {});
  const ownBuild = buildFor(instance), split = splitFor(instance);
  const signatureHelp = await load("../src/lib/lsp/signatureHelp.ts", {});
  const buildSlots = await load("../src/lib/lsp/buildSlots.ts", {});
  const store = await load("../src/store/lspStore.ts", { zustand: liveZustand });
  const types = await load("../src/types/project.ts", {});
  const bridge = await load("../src/lib/lsp/bridge.ts", {
    "../../types/project": types, "@tauri-apps/api/core": core, "../../store/solutionStore": solution, "../../store/splitStore": split,
    "../../store/lspStore": store, "../languages": languages, "./documents": documents, "./diagnostics": diagnostics,
    "./pulls": pulls, "./protocol": protocol, "./metrics": metrics, "./launch": launch, "./requests.ts": requests, "./providers.ts": providersMod, "./codeActions.ts": codeActions, "./hover.ts": hover, "./rename.ts": rename, "../../store/renameStore": renameStore, "./symbols.ts": symbols, "./navigation.ts": navigation, "./completion.ts": completion, "./completionAccept.ts": completionAccept,
    "./signatureHelp.ts": signatureHelp, "./buildSlots.ts": buildSlots, "../../store/buildStore": ownBuild,
  });
  const boundary = await load("../src/components/layout/ChipBoundary.tsx", {});
  const statusBar = await load("../src/components/layout/StatusBar.tsx", {
    "../../types/project": types,
    "../../store/solutionStore": solution, "../../store/preferencesStore": prefs, "../../store/buildStore": ownBuild,
    "../../store/lspStore": store, "../../lib/lsp/bridge": bridge, "./ChipBoundary": boundary,
  });
  return { bridge: await import(bridge), rename: await import(renameStore), lsp: await import(store), StatusBar: (await import(statusBar)).default, build: await import(ownBuild), split: await import(split) };
}

const status = (phase, revision) => ({ generation: 1, phase, terminalReason: null, caps: null, resync: [], refresh: 0, writerRoom: 0,
  unresponsive: false, health: null, workspaceReady: false, readyFallback: false, reloads: 0, watcherWarning: null, revision });
const reply = (replyStatus) => ({ kind: "routed", session: 1, uri: `file://${FILE}`, canonical: FILE, languageId: "rust",
  projectId: "p", projectName: "fx", launched: true, server: "/usr/bin/rust-analyzer", version: "1.0.0", root: "/lab/fx",
  notes: ["note"], status: replyStatus });
const batch = (record, logs = []) => ({ session: 1, batch: { status: record, events: [], logs, droppedLogs: 0 } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Start the bridge and hold the `lsp_attach` reply until `release()`. */
async function started() {
  const env = await fresh();
  const calls = [];
  let release;
  const attached = new Promise((resolve) => { release = resolve; });
  g.invoke = async (command, args) => {
    calls.push(command);
    if (command === "lsp_enabled") return true;
    if (command === "lsp_attach") { attachArgs = args; return attached; }
    return null;
  };
  let attachArgs = null;
  await env.bridge.startupComplete();
  for (let i = 0; i < 5 && !calls.includes("lsp_attach"); i += 1) await settle();
  assert.ok(calls.includes("lsp_attach"), "the active .rs tab attaches");
  // Stage 2 (S2-12): the attach always carries the selected CMake slots; this solution has none.
  assert.deepEqual(attachArgs.builds, []);
  return { ...env, calls, release, deliver: (event) => g.channel.onmessage(event) };
}

function assertDescribed(view) {
  assert.equal(view.server, "/usr/bin/rust-analyzer");
  assert.equal(view.version, "1.0.0");
  assert.equal(view.root, "/lab/fx");
  assert.deepEqual(view.notes, ["note"]);
}

test("status before registration: the reply's description is merged, the newer Channel status kept", async () => {
  const env = await started();
  env.deliver(batch(status("initializing", 2), [{ severity: 3, text: "hello" }]));
  const early = env.lsp.useLsp.getState().sessions[1];
  assert.equal(early.status.phase, "initializing");
  assert.equal(early.server, undefined, "no description before the reply");
  assert.ok(env.calls.includes("lsp_ack"), "the early batch is still acknowledged");
  assert.equal(env.lsp.useLsp.getState().output.at(-1).text, "[lsp:language server] hello");
  // A document bound to the session while the view still has no description.
  const fileId = FILE;
  env.lsp.useLsp.setState((st) => ({ docs: { ...st.docs, [fileId]: { kind: "bound", session: 1, alias: null, state: "pending" } } }));
  const earlyMarkup = renderToStaticMarkup(createElement(env.StatusBar));
  assert.doesNotMatch(earlyMarkup, /undefined/, "the hover never prints an undefined server, version or root");
  assert.match(earlyMarkup, /Phase: initializing/);
  env.release(reply(status("spawning", 1)));
  await settle();
  const view = env.lsp.useLsp.getState().sessions[1];
  assertDescribed(view);
  assert.equal(view.status.phase, "initializing", "the reply's older status does not replace the newer one");
  assert.deepEqual(view.progress, {});
  assert.equal(view.pullDegraded, null);
  const markup = renderToStaticMarkup(createElement(env.StatusBar));
  assert.match(markup, /rust-analyzer: starting/);
  assert.match(markup, /\/usr\/bin\/rust-analyzer \(1\.0\.0\)/);
});

test("registration before status: the reply creates the view and later statuses update it", async () => {
  const env = await started();
  env.release(reply(status("spawning", 1)));
  await settle();
  assertDescribed(env.lsp.useLsp.getState().sessions[1]);
  assert.equal(env.lsp.useLsp.getState().sessions[1].status.phase, "spawning");
  env.deliver(batch(status("initializing", 2)));
  const view = env.lsp.useLsp.getState().sessions[1];
  assertDescribed(view);
  assert.equal(view.status.phase, "initializing");
  assert.match(renderToStaticMarkup(createElement(env.StatusBar)), /rust-analyzer: starting/);
});

test("repeated updates keep the description, and a second reply never rolls status or progress back", () => {
  return fresh().then(({ lsp }) => {
    let view = lsp.viewWithStatus(undefined, 1, status("spawning", 1));
    view = lsp.viewWithStatus(view, 1, status("initializing", 2));
    view = lsp.viewWithAttach(view, { ...reply(status("spawning", 1)), generation: 1 });
    assertDescribed(view);
    assert.equal(view.status.revision, 2);
    view = { ...view, progress: { t: "indexing" }, pullDegraded: "slow" };
    view = lsp.viewWithStatus(view, 1, status("ready", 3));
    view = lsp.viewWithAttach(view, { ...reply(status("initializing", 2)), generation: 1, notes: [] });
    assert.equal(view.status.revision, 3);
    assert.deepEqual(view.progress, { t: "indexing" });
    assert.equal(view.pullDegraded, "slow");
    assert.deepEqual(view.notes, [], "the latest reply's description wins");
    assert.equal(lsp.serverName(view), "rust-analyzer");
    assert.equal(lsp.serverName(lsp.viewWithStatus(undefined, 1, status("spawning", 1))), "language server");
  });
});

test("a chip rendering failure is contained to an inert fallback", async () => {
  const boundaryURL = await load("../src/components/layout/ChipBoundary.tsx", {});
  const ChipBoundary = (await import(boundaryURL)).default;
  const failure = new TypeError("undefined is not an object (evaluating 'view.server.split')");
  const boundary = new ChipBoundary({ children: "chip" });
  assert.equal(boundary.render(), "chip");
  boundary.state = ChipBoundary.getDerivedStateFromError(failure);
  const markup = renderToStaticMarkup(boundary.render());
  assert.match(markup, /^<span[^>]*>language server<\/span>$/);
  assert.doesNotMatch(markup, /button|could not render|view\.server/);
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  try { boundary.componentDidCatch(failure, { componentStack: "" }); } finally { console.error = original; }
  assert.equal(logged[0][1], failure);
  // Only the chip is wrapped, keyed so it retries on the next document; the window keeps AppErrorBoundary.
  const source = await readFile(new URL("../src/components/layout/StatusBar.tsx", import.meta.url), "utf8");
  assert.match(source, /<ChipBoundary key=\{activeFileId \?\? ""\}><LanguageServerChip fileId=\{activeFileId\} \/><\/ChipBoundary>/);
  const main = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /<AppErrorBoundary><App \/><\/AppErrorBoundary>/);
});

test("↻ Restart is offered when a live session's health is error, not for a warning (decision 38)", async () => {
  const env = await started();
  env.release(reply(status("ready", 1)));
  await settle();
  const ready = (health, revision) => ({ ...status("ready", revision), workspaceReady: true, health });
  const restart = () => /Restart rust-analyzer/.test(renderToStaticMarkup(createElement(env.StatusBar)));
  env.deliver(batch(ready(null, 2)));
  assert.equal(restart(), false, "a healthy ready session shows no Restart");
  env.deliver(batch(ready({ health: "warning", quiescent: true, message: "slow" }, 3)));
  assert.equal(restart(), false, "a warning keeps the bar quiet");
  env.deliver(batch(ready({ health: "error", quiescent: true, message: "Failed to load workspaces" }, 4)));
  assert.equal(restart(), true, "an error offers the manual restart");
  env.deliver(batch(ready({ health: "ok", quiescent: true, message: null }, 5)));
  assert.equal(restart(), false, "it goes away when the server recovers");
  env.deliver(batch({ ...ready(null, 6), watcherWarning: "OS file watch limit reached" }));
  assert.equal(restart(), true, "a recorded watcher failure offers the restart (decision 28)");
  env.deliver(batch(ready(null, 7)));
  assert.equal(restart(), false, "and it goes away when the watcher failure clears");
  assert.equal(env.lsp.restartOffered("ready", "warning", null), false);
  assert.equal(env.lsp.restartOffered("ready", "ok", "limit"), true);
  assert.equal(env.lsp.restartOffered("crashed", null), true);
  assert.equal(env.lsp.restartOffered("unresponsive", null), true);
  assert.equal(env.lsp.restartOffered("ready", "ok"), false);
});

test("a truncation note on the session view is shown in the chip's detail (decisions 44 and 47)", async () => {
  const env = await started();
  env.release(reply(status("ready", 1)));
  await settle();
  const note = "References limited to 500; +105 more not shown";
  env.lsp.useLsp.setState((state) => ({ sessions: { ...state.sessions, 1: { ...state.sessions[1], notes: [...state.sessions[1].notes, note] } } }));
  assert.match(renderToStaticMarkup(createElement(env.StatusBar)), /\+105 more not shown/);
});

test("an ended session leaves its read-only tabs open, unbound and saying so (decision 51)", async () => {
  const env = await started();
  const { endedDocs } = env.lsp;
  const tabs = [{ fileId: "/ro/a.rs", readOnly: true }, { fileId: "/ws/b.rs" }];
  assert.deepEqual(endedDocs(["/ro/a.rs", "/ws/b.rs", "/gone.rs"], tabs, 3), { "/ro/a.rs": { kind: "ended", session: 3 } },
    "only read-only tabs; ordinary documents relaunch through routing as before");
  env.lsp.useLsp.setState((state) => ({ docs: { ...state.docs, [FILE]: { kind: "ended", session: 1 } } }));
  const markup = renderToStaticMarkup(createElement(env.StatusBar));
  assert.match(markup, /language server: not connected; navigate from a live session to reconnect/);
  assert.doesNotMatch(markup, /Restart/);
  const bridge = await readFile(new URL("../src/lib/lsp/bridge.ts", import.meta.url), "utf8");
  assert.match(bridge, /isNavigationOnly\(useSolution\.getState\(\)\.tabs\.filter\(isFileTab\), fileId\)\) return;/, "routing never re-attaches a read-only tab");
  assert.match(bridge, /markEnded\(tracker\.sessionEnded\(generation\), generation\)/, "the terminal-status path marks them");
  assert.match(bridge, /endedDocs\(affected, useSolution\.getState\(\)\.tabs\.filter\(isFileTab\), generation\)/, "so does the restart path");
});

test("the ended note is sticky: routing never attaches a read-only tab, however the attach is started (decision 51)", async () => {
  const env = await started();
  const { isNavigationOnly } = env.lsp;
  const tabs = [{ fileId: "/ro/a.rs", readOnly: true }, { fileId: "/ws/b.rs" }];
  assert.equal(isNavigationOnly(tabs, "/ro/a.rs"), true);
  assert.equal(isNavigationOnly(tabs, "/ws/b.rs"), false);
  assert.equal(isNavigationOnly(tabs, "/missing.rs"), false);
  const bridge = await readFile(new URL("../src/lib/lsp/bridge.ts", import.meta.url), "utf8");
  const attach = bridge.slice(bridge.indexOf("async function attachActive"), bridge.indexOf("lsp_attach", bridge.indexOf("async function attachActive")));
  assert.match(attach, /if \(isNavigationOnly\(tabs, fileId\)\) return;/, "attachActive, which gate.scheduleLaunch() calls after a restart, skips it before anything is written");
  assert.ok(attach.indexOf("isNavigationOnly") < attach.indexOf('kind: "waiting"'), "and before the 'waiting' entry would replace `ended`");
  const onActive = bridge.slice(bridge.indexOf("function onActive"), bridge.indexOf("async function attachActive"));
  assert.match(onActive, /isNavigationOnly\(useSolution\.getState\(\)\.tabs\.filter\(isFileTab\), fileId\)\) return;/);
});

test("closing the solution clears the ended sessions' Monaco markers on every model, not only on models a tab still maps to (design: Semantics)", async () => {
  const env = await started();
  const set = [];
  const model = { uri: { toString: () => FILE }, isDisposed: () => false, onDidChangeContent: () => ({ dispose() {} }), onWillDispose: () => ({ dispose() {} }),
    getValue: () => "fn main() {}", getEOL: () => "\n", getVersionId: () => 1, getLanguageId: () => "rust" };
  const noop = () => ({ dispose() {} });
  const monaco = {
    editor: { getModels: () => [model], getModel: () => model, onDidCreateModel: noop, registerEditorOpener: noop, addEditorAction: noop, registerCommand: noop,
      setModelMarkers: (m, owner, markers) => set.push([owner, markers.length]) },
    languages: new Proxy({}, { get: () => noop }),
    Uri: { parse: (text) => ({ toString: () => text }) }, KeyCode: {},
  };
  env.bridge.attachMonaco(monaco);
  env.deliver({ session: 1, batch: { status: status("ready", 3), events: [], logs: [], droppedLogs: 0 } });
  set.length = 0;
  const { useSolution } = await import(solution);
  useSolution.setState({ clnPath: "/lab/other/other.cln", rootPath: "/lab/other" });
  for (const owner of ["lsp:1:push", "lsp:1:pull"]) assert.ok(set.some(([o, n]) => o === owner && n === 0), `${owner} cleared on the old model`);
  const bridge = await readFile(new URL("../src/lib/lsp/bridge.ts", import.meta.url), "utf8");
  assert.match(bridge, /diagnostics\.clearSession\(generation\); clearSessionMarkers\(generation\);/);
});

test("a symlinked path whose real file is not project-owned shows its reason on the chip, not nothing (decision 52, Option A)", async () => {
  const env = await started();
  env.lsp.useLsp.setState((state) => ({ docs: { ...state.docs, [FILE]: { kind: "symlinked", reason: "opened through a symlink; open the real path for language features" } } }));
  const markup = renderToStaticMarkup(createElement(env.StatusBar));
  assert.match(markup, /opened through a symlink; open the real path for language features/);
  env.lsp.useLsp.setState((state) => ({ docs: { ...state.docs, [FILE]: { kind: "notRouted", reason: "no owning project" } } }));
  assert.doesNotMatch(renderToStaticMarkup(createElement(env.StatusBar)), /symlink/, "an ordinary unowned file still shows no chip");
});

test("Save As: the old path's model loses the markers the store cleared, though no tab maps to it any more (IDE run N3)", async (t) => {
  globalThis.requestAnimationFrame ??= (run) => setTimeout(run, 0);
  const env = await started();
  const COPY = "/lab/fx/src/main_copy.rs";
  const set = [];
  const noop = () => ({ dispose() {} });
  const makeModel = (path) => ({ path, uri: { toString: () => path }, isDisposed: () => false, onDidChangeContent: noop, onWillDispose: noop,
    getValue: () => "fn main() {}", getEOL: () => "\n", getVersionId: () => 1, getLanguageId: () => "rust" });
  const models = new Map([[FILE, makeModel(FILE)], [COPY, makeModel(COPY)]]);
  const monaco = {
    editor: { getModels: () => [...models.values()], getModel: (uri) => models.get(uri.toString()) ?? null, onDidCreateModel: noop,
      registerEditorOpener: noop, addEditorAction: noop, registerCommand: noop, setModelMarkers: (m, owner, markers) => set.push([m.path, owner, markers.length]) },
    languages: new Proxy({}, { get: () => noop }),
    Uri: { parse: (text) => ({ toString: () => text }) }, KeyCode: {},
  };
  env.bridge.attachMonaco(monaco);
  env.deliver({ session: 1, batch: { status: status("ready", 3), events: [], logs: [], droppedLogs: 0 } });
  const uri = `file://${FILE}`;
  const error = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } }, severity: 1, message: "Expected unqualified-id", source: "clang" };
  env.deliver({ session: 1, batch: { status: null, events: [{ kind: "diagnostics", uri, version: 1, diagnostics: [error] }], logs: [], droppedLogs: 0 } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(set.some(([path, owner, n]) => path === FILE && owner === "lsp:1:push" && n === 1), "the marker was shown on the original");
  // Save As: the tab moves to the copy; the old path's model stays alive with no tab.
  const { useSolution } = await import(solution);
  const original = useSolution.getState();
  t.after(() => useSolution.setState({ tabs: original.tabs, activeFileId: original.activeFileId }));
  useSolution.setState((state) => ({ tabs: state.tabs.map((t) => ({ ...t, fileId: COPY, name: "main_copy.rs" })), activeFileId: COPY }));
  set.length = 0;
  // The server clears the old path after didClose.
  env.deliver({ session: 1, batch: { status: null, events: [{ kind: "diagnostics", uri, version: null, diagnostics: [] }], logs: [], droppedLogs: 0 } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(set.filter(([path]) => path === FILE), [[FILE, "lsp:1:push", 0]], "the old model's marker is cleared with the store");
  assert.equal(env.lsp.useLsp.getState().problems.length, 0, "Problems agrees with the editor");
  assert.ok(!set.some(([path]) => path === COPY), "the copy's model is not touched by the old path's publish");
});

test("close then reopen: a closed tab's model follows the store, and the reopened tab shows only current markers (IDE run N3)", async () => {
  globalThis.requestAnimationFrame ??= (run) => setTimeout(run, 0);
  const env = await started();
  const set = [];
  const noop = () => ({ dispose() {} });
  const model = { path: FILE, uri: { toString: () => FILE }, isDisposed: () => false, onDidChangeContent: noop, onWillDispose: noop,
    getValue: () => "fn main() {}", getEOL: () => "\n", getVersionId: () => 1, getLanguageId: () => "rust" };
  const monaco = {
    editor: { getModels: () => [model], getModel: (uri) => uri.toString() === FILE ? model : null, onDidCreateModel: noop,
      registerEditorOpener: noop, addEditorAction: noop, registerCommand: noop, setModelMarkers: (m, owner, markers) => set.push([owner, markers.length]) },
    languages: new Proxy({}, { get: () => noop }),
    Uri: { parse: (text) => ({ toString: () => text }) }, KeyCode: {},
  };
  env.bridge.attachMonaco(monaco);
  env.deliver({ session: 1, batch: { status: status("ready", 3), events: [], logs: [], droppedLogs: 0 } });
  const uri = `file://${FILE}`;
  const publish = (diagnostics) => env.deliver({ session: 1, batch: { status: null, events: [{ kind: "diagnostics", uri, version: null, diagnostics }], logs: [], droppedLogs: 0 } });
  const error = (message) => ({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 1, message });
  const frame = () => new Promise((resolve) => setTimeout(resolve, 5));
  publish([error("old")]);
  await frame();
  const { useSolution } = await import(solution);
  const tabs = useSolution.getState().tabs;
  useSolution.setState({ tabs: [], activeFileId: null });   // closed; the editor keeps the model by path
  set.length = 0;
  publish([]);
  await frame();
  assert.deepEqual(set, [["lsp:1:push", 0]], "the closed tab's model is cleared with the store");
  useSolution.setState({ tabs, activeFileId: FILE });       // reopened on the same model
  set.length = 0;
  publish([error("new")]);
  await frame();
  assert.deepEqual(set, [["lsp:1:push", 1]]);
  assert.deepEqual(env.lsp.useLsp.getState().problems.map((p) => p.message ?? p.diagnostic?.message), ["new"], "Problems agrees");
});

const PROVISIONAL = { missing: "compile_commands.json in /lab/c/app/build", consequence: "clangd is guessing the compiler flags, so its diagnostics are provisional",
  fix: "Turn on the export in the project: set(CMAKE_EXPORT_COMPILE_COMMANDS ON) in CMakeLists.txt; then Build the selected configuration and press ↻ Restart" };

test("no compilation database: the chip is amber with ⚠, says what is missing and how to fix it, and offers ↻ Restart (IDE run N1)", async () => {
  const env = await started();
  env.release({ ...reply(status("ready", 1)), provisional: PROVISIONAL });
  await settle();
  env.deliver(batch({ ...status("ready", 2), workspaceReady: true }));
  const html = renderToStaticMarkup(createElement(env.StatusBar));
  assert.match(html, /text-amber-400/, "a warning state, not plain grey");
  assert.match(html, /provisional ⚠/);
  assert.match(html, /title="Diagnostics are provisional\. Missing compile_commands\.json in \/lab\/c\/app\/build: clangd is guessing/, "the first line of the detail");
  assert.match(html, /CMAKE_EXPORT_COMPILE_COMMANDS/);
  assert.match(html, /Restart rust-analyzer/, "the restart that picks up a new database is offered");
  assert.equal(env.lsp.useLsp.getState().sessions[1].provisional.missing, PROVISIONAL.missing, "kept on the session view");
  assert.deepEqual(env.lsp.provisionalNotices(env.lsp.useLsp.getState().sessions).map((n) => n.generation), [1], "one Problems notice");
  // A later reply without the flag (a database appeared after ↻ Restart) clears it.
  env.lsp.useLsp.setState((state) => ({ sessions: { ...state.sessions, 1: env.lsp.viewWithAttach(state.sessions[1], { generation: 1, server: "s", version: "v", root: "r", notes: [], status: status("ready", 3) }) } }));
  assert.equal(env.lsp.useLsp.getState().sessions[1].provisional, null);
  assert.doesNotMatch(renderToStaticMarkup(createElement(env.StatusBar)), /provisional/);
  assert.equal(env.lsp.restartOffered("ready", "ok", null, PROVISIONAL), true);
  assert.equal(env.lsp.restartOffered("ready", "ok", null, null), false);
  // An ended session's notice goes away with it.
  env.deliver(batch(status("exited", 4)));
  env.lsp.useLsp.setState((state) => ({ sessions: { ...state.sessions, 1: { ...state.sessions[1], provisional: PROVISIONAL } } }));
  assert.deepEqual(env.lsp.provisionalNotices(env.lsp.useLsp.getState().sessions), []);
});

test("a provisional session's markers carry a provisional source; severity stays the server's (IDE run N1)", async () => {
  globalThis.requestAnimationFrame ??= (run) => setTimeout(run, 0);
  const env = await started();
  env.release({ ...reply(status("ready", 1)), provisional: PROVISIONAL });
  await settle();
  const markers = [];
  const noop = () => ({ dispose() {} });
  const model = { uri: { toString: () => FILE }, isDisposed: () => false, onDidChangeContent: noop, onWillDispose: noop,
    getValue: () => "fn main() {}", getEOL: () => "\n", getVersionId: () => 1, getLanguageId: () => "rust" };
  env.bridge.attachMonaco({
    editor: { getModels: () => [model], getModel: () => model, onDidCreateModel: noop, registerEditorOpener: noop, addEditorAction: noop, registerCommand: noop,
      setModelMarkers: (m, owner, list) => markers.push(...list) },
    languages: new Proxy({}, { get: () => noop }),
    Uri: { parse: (text) => ({ toString: () => text }) }, KeyCode: {},
  });
  const error = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } }, severity: 1, message: "'shared.h' file not found", source: "clang" };
  env.deliver({ session: 1, batch: { status: null, events: [{ kind: "diagnostics", uri: `file://${FILE}`, version: 1, diagnostics: [error] }], logs: [], droppedLogs: 0 } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(markers.length, 1);
  assert.equal(markers[0].source, "clang · provisional");
  assert.equal(markers[0].severity, 8, "an error stays an error: nothing real is hidden");
  assert.equal(env.lsp.provisionalSource(undefined), "language server · provisional");
});

test("a renamed or Saved As path leaves the docs bookkeeping; the new path is the only one bound (IDE run N8)", async (t) => {
  const env = await started();
  env.release(reply(status("ready", 1)));
  await settle();
  assert.equal(env.lsp.useLsp.getState().docs[FILE]?.kind, "bound", "bound before the rename");
  const { useSolution } = await import(solution);
  const original = useSolution.getState();
  t.after(() => useSolution.setState({ tabs: original.tabs, activeFileId: original.activeFileId }));
  const RENAMED = "/lab/fx/src/main_renamed.rs";
  useSolution.setState((state) => ({ tabs: state.tabs.map((tab) => ({ ...tab, fileId: RENAMED, name: "main_renamed.rs" })), activeFileId: RENAMED }));
  await settle();
  assert.equal(FILE in env.lsp.useLsp.getState().docs, false, "the old path is no longer bound");
  useSolution.setState({ tabs: [], activeFileId: null });
  await settle();
  assert.equal(RENAMED in env.lsp.useLsp.getState().docs, false, "closing a tab drops its entry too");
});

test("a configuration switch re-checks the active document; a superseded server ends and the project moves (IDE run N9)", async () => {
  const env = await started();
  env.release(reply(status("ready", 1)));
  await settle();
  env.deliver(batch({ ...status("ready", 2), workspaceReady: true }));
  const attaches = [];
  g.invoke = async (command, args) => {
    // The backend retires a superseded session once: later attaches find the new one and supersede nothing.
    if (command === "lsp_attach") { attaches.push(args); return { ...reply({ ...status("ready", 1), generation: 2 }), session: 2, superseded: attaches.length === 1 ? [1] : [] }; }
    return null;
  };
  const { useBuild } = env.build;
  useBuild.setState({ mainChoices: { build: "Release", run: null, debug: null } });
  for (let i = 0; i < 5 && attaches.length === 0; i += 1) await settle();
  assert.equal(attaches.length, 1, "switching the Build configuration re-attaches the active document");
  for (let i = 0; i < 5; i += 1) await settle();
  const docs = env.lsp.useLsp.getState().docs;
  assert.equal(docs[FILE]?.kind, "bound");
  assert.equal(docs[FILE]?.session, 2, "the document is on the new server");
  assert.ok(!Object.values(docs).some((d) => d.kind === "bound" && d.session === 1), "nothing is left on the superseded one");
  // A finished build re-checks too; an unchanged identity simply attaches to the same session.
  const before = attaches.length;
  useBuild.setState({ status: "running" });
  useBuild.setState({ status: "success" });
  for (let i = 0; i < 5 && attaches.length === before; i += 1) await settle();
  assert.equal(attaches.length, before + 1, "a successful build (a configure may have written the database) re-checks once");
});

// ---- Stage 4: files Craidd watches for the server, and what the adapter declares ----

const ready = (over, revision) => ({ ...status("ready", revision), workspaceReady: null, projectChanged: 0, fileWatching: null, fileChecks: false, ...over });

test("a project file changed on disk resolves the project again; an ordinary status does not (Stage 4)", async () => {
  const env = await started();
  env.release(reply(ready({}, 1)));
  await settle();
  const attaches = () => env.calls.filter((c) => c === "lsp_attach").length;
  const first = attaches();
  env.deliver(batch(ready({ projectChanged: 0 }, 2)));
  await settle();
  assert.equal(attaches(), first);
  env.deliver(batch(ready({ projectChanged: 1 }, 3)));
  await settle();
  assert.equal(attaches(), first + 1);
});

test("files are checked on focus, after a build and after the terminal, only where Craidd cannot watch (Stage 4)", async () => {
  const env = await started();
  env.release(reply(ready({ fileWatching: "File watching: Craidd watches 3 folders" }, 1)));
  await settle();
  const checks = () => env.calls.filter((c) => c === "lsp_check_files").length;
  const everything = () => {
    g.listeners.focus();
    g.listeners["craidd:terminal-quiet"]();
    env.build.useBuild.setState({ status: "running" });
    env.build.useBuild.setState({ status: "failed" });
  };
  everything();
  assert.equal(checks(), 0, "a working watcher needs no checks");
  assert.match(renderToStaticMarkup(createElement(env.StatusBar)), /Craidd watches 3 folders/);
  env.deliver(batch(ready({ fileWatching: "File watching: limited", fileChecks: true }, 2)));
  everything();
  assert.equal(checks(), 3);
  env.deliver(batch(ready({ fileChecks: true, phase: "exited" }, 3)));
  everything();
  assert.equal(checks(), 3, "an ended session asks for nothing");
});

test("an attach that fails says so instead of waiting forever", async () => {
  const env = await fresh();
  g.invoke = async (command) => { if (command === "lsp_enabled") return true; if (command === "lsp_attach") throw "it broke"; return null; };
  await env.bridge.startupComplete();
  for (let i = 0; i < 5; i += 1) await settle();
  assert.deepEqual(env.lsp.useLsp.getState().docs[FILE], { kind: "unavailable", reason: "it broke" });
});

test("Monaco speaks for a document only when it has no server and none is on its way (S4-6)", async () => {
  const { lsp } = await fresh();
  const phase = (p) => ({ enabled: true, decided: true, docs: { f: { kind: "bound", session: 1, alias: null, state: "open" } }, sessions: { 1: { status: { phase: p } } } });
  const doc = (kind) => ({ ...phase("ready"), docs: kind ? { f: { kind, reason: "" } } : {} });
  const says = (state, file = "f", solution = true) => lsp.monacoAnswers(state, file, solution);
  for (const p of ["spawning", "initializing", "ready", "shuttingDown"]) assert.equal(says(phase(p)), false, p);
  for (const p of ["exited", "crashed", "failed"]) assert.equal(says(phase(p)), true, p);
  for (const kind of ["unavailable", "notRouted", "none", "symlinked", "ended"]) assert.equal(says(doc(kind)), true, kind);
  assert.equal(says(doc("waiting")), false);
  assert.equal(says(doc(null)), false, "about to attach, or left before it did");
  assert.equal(says({ ...doc(null), decided: false }), false, "startup has not settled it yet");
  assert.equal(says({ ...doc(null), enabled: false }), true, "CRAIDD_LSP=0");
  assert.equal(says(doc(null), "f", false), true, "no solution, no servers");
  assert.equal(says(doc("waiting"), null), true, "a diff belongs to no tab");
});

test("without its server a TypeScript document says it is limited to open files; a Rust one does not", async () => {
  const { lsp } = await fresh();
  for (const file of ["/a.ts", "/a.tsx", "/a.d.mts", "/a.cjs", "/A.JS"]) assert.equal(lsp.hasMonacoFallback(file), true, file);
  for (const file of ["/a.rs", "/a.json", "/ts", "/a.css"]) assert.equal(lsp.hasMonacoFallback(file), false, file);
  const source = await readFile(new URL("../src/components/layout/StatusBar.tsx", import.meta.url), "utf8");
  assert.match(source, /language server unavailable\{limited\}/);
});

test("a file only in the side view attaches too, and leaves its server when the side view closes", async () => {
  const env = await started();
  env.release(reply(status("ready", 1)));
  await settle();
  const { useSolution } = await import(solution);
  const { useSplit } = env.split;
  const docs = () => env.lsp.useLsp.getState().docs;
  const side = "/lab/fx/src/side.rs";
  const original = useSolution.getState().tabs;
  const show = (extra) => useSolution.setState({ tabs: [...original, { kind: "file", id: side, fileId: side, name: "side.rs", language: "rust", content: "", originalContent: "", ...extra }] });
  const wait = async () => { for (let i = 0; i < 10; i += 1) await settle(); };
  const attached = [];
  g.invoke = async (command, args) => { if (command !== "lsp_attach") return null; attached.push(args.file); return { ...reply(status("ready", 1)), uri: `file://${args.file}`, canonical: args.file }; };
  try {
    show();
    useSplit.setState({ sideFileId: side });
    await wait();
    assert.deepEqual(attached, [side], "the main view's file is not attached again");
    assert.equal(docs()[side].kind, "bound");
    useSplit.setState({ sideFileId: null });
    assert.equal(side in docs(), false, "released with the side view");
    assert.equal(docs()[FILE].kind, "bound", "the main view's file stays");

    useSplit.setState({ sideFileId: side });
    await wait();
    show({ dirty: true });
    useSplit.setState({ sideFileId: null });
    assert.equal(docs()[side].kind, "bound", "unsaved work stays with its server");

    show();
    useSolution.setState({ activeFileId: side });
    useSplit.setState({ sideFileId: side });
    useSolution.setState({ activeFileId: FILE });
    useSplit.setState({ sideFileId: null });
    assert.equal(docs()[side].kind, "bound", "a tab the main view has shown stays, like any other tab");

    // Closed while its attach is still on the way: the late reply binds nothing.
    useSolution.setState({ tabs: original });
    show();
    let answer;
    g.invoke = (command, args) => command === "lsp_attach" ? new Promise((resolve) => { answer = () => resolve({ ...reply(status("ready", 1)), uri: `file://${args.file}`, canonical: args.file }); }) : Promise.resolve(null);
    useSplit.setState({ sideFileId: side });
    await wait();
    assert.equal(docs()[side].kind, "waiting");
    useSplit.setState({ sideFileId: null });
    answer();
    await wait();
    assert.equal(side in docs(), false);
  } finally { useSolution.setState({ tabs: original, activeFileId: FILE }); }
});

// F2 before the idle attach: the launch is held here until the user, or the test, wants it.
async function heldFile(t) {
  const idle = window.requestIdleCallback;
  const held = [];
  window.requestIdleCallback = (run) => { held.push(run); return held.length; };
  t.after(() => { window.requestIdleCallback = idle; });
  const { useSolution } = await import(solution);
  useSolution.setState((state) => ({ clnPath: "/lab/fx/fx.cln", activeFileId: FILE, tabs: [{ ...state.tabs[0], kind: "file", id: FILE, fileId: FILE, name: "main.rs", readOnly: false, content: "fn main() {}" }] }));
  const env = await fresh();
  const calls = [];
  let answer = null;
  g.invoke = async (command, args) => {
    calls.push(command);
    if (command === "lsp_enabled") return true;
    if (command === "lsp_attach") { calls.push(args.reason); return new Promise((resolve) => { answer = resolve; }); }
    if (command === "lsp_open") return { state: "synced", epoch: 1, version: 1 };
    if (command === "lsp_prepare_rename") return { kind: "result", epoch: 1, uri: `file://${FILE}`, value: { placeholder: "main" } };
    return null;
  };
  const noop = () => ({ dispose() {} });
  let action = null;
  const model = { uri: { toString: () => FILE }, isDisposed: () => false, onDidChangeContent: noop, onWillDispose: noop,
    getValue: () => "fn main() {}", getEOL: () => "\n", getVersionId: () => 1, getLanguageId: () => "rust" };
  await env.bridge.startupComplete();
  env.bridge.attachMonaco({
    editor: { getModels: () => [model], getModel: () => model, onDidCreateModel: noop, registerEditorOpener: noop, addEditorAction: (a) => { action = a; }, registerCommand: noop, getEditors: () => [], onDidCreateEditor: noop, setModelMarkers() {} },
    languages: new Proxy({}, { get: () => noop }), Uri: { parse: (text) => ({ toString: () => text }) }, KeyCode: {},
  });
  return { ...env, calls, press: () => action.run({ getModel: () => model, getPosition: () => ({ lineNumber: 1, column: 5 }) }),
    dialog: () => env.rename.useRename.getState().dialog, attach: (value) => answer(value), deliver: (event) => g.channel.onmessage(event) };
}
const renames = { ...status("ready", 5), workspaceReady: true, caps: { sync: "incremental", rename: true, completion: null, signatureHelp: null } };

test("F2 before the idle attach: attached at once, waited for, then the rename dialog", async (t) => {
  const env = await heldFile(t);
  await settle();
  assert.ok(!env.calls.includes("lsp_attach"), "opening a file still waits for idle time");
  const pressed = env.press();
  await settle();
  assert.deepEqual(env.calls.filter((c) => c === "lsp_attach" || c === "asked"), ["lsp_attach", "asked"]);
  assert.deepEqual(env.dialog(), { waiting: true });
  env.attach(reply(status("initializing", 1)));
  await settle();
  assert.deepEqual(env.dialog(), { waiting: true }, "still waiting while the server starts");
  env.deliver(batch(renames));
  await pressed;
  assert.equal(env.dialog().target?.old, "main", JSON.stringify(env.dialog()));
  await env.press();
  assert.equal(env.calls.filter((c) => c === "lsp_attach").length, 1, "attached once");
});

test("F2 while waiting: leaving the dialog gives up, and a file with no server says why at once", async (t) => {
  const env = await heldFile(t);
  const pressed = env.press();
  await settle();
  env.rename.useRename.getState().close();
  await pressed;
  env.attach(reply(renames));
  await settle();
  assert.equal(env.dialog(), null, "nothing opens later");
  assert.ok(!env.calls.includes("lsp_prepare_rename"));

  const none = await heldFile(t);
  const second = none.press();
  await settle();
  none.attach({ kind: "unavailable", reason: "TypeScript 7 or later was not found." });
  await second;
  assert.match(none.dialog().reason, /TypeScript 7 or later was not found/);
});

test("F2 with a server that does not get ready: the wait ends, and the reason matches the status bar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = async () => { for (let i = 0; i < 50; i += 1) await Promise.resolve(); };
  for (const [phase, why] of [["initializing", /still starting/], ["ready", /has not finished reading this file/]]) {
    const env = await heldFile(t);
    const open = g.invoke;
    g.invoke = (command, args) => (command === "lsp_open" ? new Promise(() => {}) : open(command, args));
    const pressed = env.press();
    await tick();
    env.attach(reply(phase === "ready" ? renames : status(phase, 1)));
    await tick();
    t.mock.timers.tick(4900); await tick();
    assert.deepEqual(env.dialog(), { waiting: true }, phase);
    t.mock.timers.tick(200);
    if (phase === "initializing") { await pressed; assert.match(env.dialog().reason, why); }
    else { await tick(); assert.match(env.dialog().reason ?? JSON.stringify(env.dialog()), why); }
  }
});
