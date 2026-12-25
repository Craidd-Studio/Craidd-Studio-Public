// Craidd's debug adapter for Tauri apps in development. It stands between Craidd and
// lldb-dap: everything about Rust passes through as it is, and each window of the app is
// added as one more thread, debugged through WebKitGTK's inspector and Vite's source maps.
// Design: docs/feats/debugging/design-typescript-debugging.md
import { spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { emit, event, firstLine, generatedOf, inlineMap, MAX_CHILDREN, onMessages, originalOf, readMap, say, sendText, show } from "./debug_adapter_shared.mjs";

/** Above every Linux thread id and every id lldb-dap hands out, and still an exact number in JavaScript. */
const WINDOW_IDS = 2 ** 50;
const MAX_SAME_LINE_STEPS = 50;
const QUIET_AFTER = 30_000;
const WINDOW_FILE = /\.[cm]?[jt]sx?$/i;
const RUST_IS_PAUSED = "Rust is paused, and the window can only answer while Rust runs. Continue Rust to see this.";

// ── lldb-dap ──────────────────────────────────────────────
const { CRAIDD_LLDB_DAP: lldbPath, CRAIDD_NODE_OPTIONS: nodeOptions, ...environment } = process.env;
if (nodeOptions !== undefined) environment.NODE_OPTIONS = nodeOptions;
const lldb = spawn(lldbPath, [], { env: environment, stdio: ["pipe", "pipe", "inherit"] });
lldb.once("error", (error) => { say(`Could not start ${lldbPath}: ${error.message}`); process.exit(1); });
lldb.once("exit", (code) => process.exit(code ?? 1));
lldb.stdin.on("error", () => {});
process.stdin.on("end", () => lldb.stdin.end());

let app = null; // What the launch request said about the window: { root, url }.
let port = 0;
/** What stopped Rust, while it is stopped. The window's inspector lives in the Rust process, so it is silent then. */
let rustStop = null;
let rustStopped = () => {};
let untilRustStops = new Promise((resolve) => { rustStopped = resolve; });
let ending = false;
let rustThreads = [];
let reminder;
let shown = null; // The window that Craidd was last told is paused. Any "continued" makes Craidd forget it.
const asked = new Map(); // Requests on their way through lldb-dap whose answer matters here.

onMessages(process.stdin, (text) => {
  const message = JSON.parse(text);
  const { command, arguments: args = {} } = message;
  if (command === "setBreakpoints" && WINDOW_FILE.test(args.source?.path ?? "")) return void answer(message);
  if ([args.threadId, args.frameId, args.variablesReference].some((id) => id >= WINDOW_IDS)) return void answer(message);
  if (command === "disconnect") ending = true;
  if (["threads", "continue", "next", "stepIn", "stepOut"].includes(command)) asked.set(message.seq, command);
  if (command !== "launch" || !args.craiddWindow) return sendText(lldb.stdin, text);
  const { craiddWindow, ...launch } = args;
  app = { root: realpathSync(craiddWindow.root), url: new URL(craiddWindow.url) };
  void freePort().then((free) => {
    port = free;
    // On this machine only, at a random port, and only for this run.
    // A list, because LLDB 18 ignores an object.
    const name = "WEBKIT_INSPECTOR_HTTP_SERVER=";
    launch.env = [...(launch.env ?? []).filter((entry) => !entry.startsWith(name)), `${name}127.0.0.1:${port}`];
    sendText(lldb.stdin, JSON.stringify({ ...message, arguments: launch }));
  });
});

onMessages(lldb.stdout, (text) => {
  const message = JSON.parse(text);
  const { type, body } = message;
  if (type === "response") {
    const command = asked.get(message.request_seq);
    asked.delete(message.request_seq);
    if (command === "threads" && message.success) rustThreads = body.threads ?? [];
    // lldb-dap won't list threads while Rust runs, and a window can pause then: use the last list.
    if (command === "threads" && windows.size && (message.success || message.message === "notStopped")) {
      const threads = [...rustThreads, ...[...windows.values()].map(({ id, name }) => ({ id, name }))];
      const { message: _refusal, ...rest } = message;
      return sendText(process.stdout, JSON.stringify({ ...rest, success: true, body: { threads } }));
    }
    sendText(process.stdout, text);
    if (command && command !== "threads" && message.success) rustRuns();
    return;
  }
  if (type === "event" && message.event === "process" && app) void findWindows();
  if (type === "event" && message.event === "stopped") { rustStop = message; shown = null; rustStopped(); }
  if (type === "event" && message.event === "thread") {
    rustThreads = rustThreads.filter(({ id }) => id !== body.threadId);
    if (body.reason === "started") rustThreads.push({ id: body.threadId, name: `Thread ${body.threadId}` });
  }
  if (type === "event" && ["exited", "terminated"].includes(message.event)) ending = true;
  sendText(process.stdout, text);
  if (type === "event" && message.event === "continued") rustRuns();
});

/** Craidd takes Rust's word that everything runs, so a window that is still paused has to say so again. */
function rustRuns() {
  if (!rustStop) return;
  rustStop = null;
  untilRustStops = new Promise((resolve) => { rustStopped = resolve; });
  remind();
}

/** Show a window that is still paused, if Craidd doesn't know of one. */
function showPaused() {
  const window = [...windows.values()].find(({ frames }) => frames.length);
  if (window && !rustStop && !shown) stoppedAt(window);
}

/** After the user let one side go on, that waits a little: a step is over in a moment, and its own stop comes first. */
function remind() {
  clearTimeout(reminder);
  reminder = setTimeout(showPaused, 150);
}

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer().once("error", reject).listen(0, "127.0.0.1", () => { const { port: free } = server.address(); server.close(() => resolve(free)); });
});

async function answer({ seq, command, arguments: args }) {
  const reply = (body) => emit({ type: "response", request_seq: seq, command, ...body });
  try {
    if (!Object.hasOwn(handlers, command)) throw new Error("the window's debugger does not support this");
    reply({ success: true, body: (await handlers[command](args)) ?? {} });
  } catch (error) {
    reply({ success: false, message: error.message });
  }
}

// ── The app's windows ─────────────────────────────────────
const windows = new Map(); // By their address on the inspector's port.
const lost = new Set();
let nextWindow = 0;

async function findWindows() {
  let waited = 0;
  let first = true;
  for (; !ending; await new Promise((resolve) => setTimeout(resolve, first ? 100 : 1000))) {
    if (rustStop) continue;
    const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }).then((reply) => reply.text(), () => "");
    const found = [...new Set(page.match(/\/socket\/\d+\/\d+\/WebPage/g))].filter((address) => !windows.has(address) && !lost.has(address));
    if (first && !found.length && !rustStop && (waited += 100) === QUIET_AFTER) {
      say("The app's window did not offer a debugger, so breakpoints in its TypeScript won't stop. It needs WebKitGTK's inspector, which a debug build has unless the app turned it off. Rust debugging continues.");
    }
    for (const address of found) await openWindow(address, first).catch((error) => { windows.delete(address); lost.add(address); if (!ending) say(`Could not debug a window: ${error.message}`); });
    if (found.length) first = false;
  }
}

async function openWindow(address, atStart) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${address}`);
  const window = { id: WINDOW_IDS + ++nextWindow, name: nextWindow === 1 ? "Tauri window" : `Tauri window ${nextWindow}`,
    socket, target: null, requests: 0, waiting: new Map(), scripts: new Map(), frames: [], step: null, pausing: false, binding: Promise.resolve() };
  let ready;
  const attached = new Promise((resolve) => { ready = resolve; });
  // Messages are read one after another: some arrive as binary, whose text takes a moment to read.
  let reading = Promise.resolve();
  socket.onmessage = ({ data }) => {
    reading = reading.then(async () => {
      const { method, params } = JSON.parse(typeof data === "string" ? data : await data.text());
      if (method === "Target.targetCreated" && params.targetInfo.type === "page" && !params.targetInfo.isProvisional) { window.target = params.targetInfo.targetId; ready(); }
      if (method === "Target.didCommitProvisionalTarget") { forget(window); unanswered(window, "the page was replaced"); window.target = params.newTargetId; void enable(window).catch(() => {}); }
      if (method === "Target.dispatchMessageFromTarget" && params.targetId === window.target) receive(window, JSON.parse(params.message));
    }).catch((error) => say(`Window debugger: ${error.message}`));
  };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("its debugger refused the connection")); });
  windows.set(address, window);
  socket.onclose = () => void closed(address, window);
  let waited = 0;
  let patience;
  const silent = new Promise((_, reject) => {
    patience = setInterval(() => { if (!rustStop && ++waited === 15) reject(new Error("its debugger did not answer. This WebKitGTK may not fit Craidd's debugger. Rust debugging continues.")); }, 1000);
  });
  try { await Promise.race([attached.then(() => enable(window)), silent]); }
  catch (error) { socket.onclose = null; socket.close(); throw error; }
  finally { clearInterval(patience); }
  event("thread", { reason: "started", threadId: window.id });
  void name(window);
  const points = [...wanted.values()].flatMap((file) => file.points).length;
  if (!atStart) return;
  say(`Debugging the window's TypeScript too, through a port only this computer can reach (127.0.0.1:${port}).`);
  if (!points) return;
  // The page began to load before the debugger could reach it, so code that runs once has already run.
  say("Reloading the window once, so breakpoints in code that runs as it loads can stop.");
  await rpc(window, "Page.reload").catch(() => {});
}

/** Tauri tells each page which window it is in, once the page has begun to load. */
async function name(window) {
  if (window.named) return;
  const { result, wasThrown } = await rpc(window, "Runtime.evaluate", { expression: "window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label",
    returnByValue: true, doNotPauseOnExceptionsAndMuteConsole: true }).catch(() => ({ wasThrown: true }));
  if (wasThrown || typeof result.value !== "string" || !result.value || window.named) return;
  window.named = true;
  window.name = `Tauri window: ${firstLine(result.value)}`;
  event("thread", { reason: "started", threadId: window.id }); // Craidd asks for the names again.
}

async function enable(window) {
  const { target } = window;
  try { await enablePage(window); }
  catch (error) { if (window.target === target) throw error; } // Otherwise the page was replaced, and the new one is enabled by itself.
}

async function enablePage(window) {
  for (const domain of ["Inspector", "Runtime", "Page", "Debugger"]) await rpc(window, `${domain}.enable`);
  // Stepping passes over the framework, Vite's own code and Tauri's.
  await rpc(window, "Debugger.setShouldBlackboxURL", { url: "/node_modules/|/@vite/|/@react-refresh|/@id/", shouldBlackbox: true, isRegex: true }).catch(() => {});
  await rpc(window, "Debugger.setPauseOnExceptions", { state: "uncaught" });
  await rpc(window, "Debugger.setPauseOnDebuggerStatements", { enabled: true }).catch(() => {});
  await rpc(window, "Debugger.setBreakpointsActive", { active: true });
  await rpc(window, "Inspector.initialized").catch(() => {});
  for (const [file, { points }] of wanted) if (points.length) await bindFile(window, file, points);
}

function forget(window) {
  window.scripts.clear();
  resumed(window);
  for (const { points } of wanted.values()) for (const point of points) point.remotes.delete(window);
}

/** Nothing may wait for a page that is gone: Continue waits for breakpoints to be in place. */
function unanswered(window, message) {
  for (const settle of window.waiting.values()) settle({ error: { message } });
  window.waiting.clear();
}

async function closed(address, window) {
  windows.delete(address);
  lost.add(address);
  forget(window);
  unanswered(window, "the window has closed");
  if (ending) return;
  event("thread", { reason: "exited", threadId: window.id });
  if (rustStop) return;
  // WebKit serves one debugger at a time and drops the last one for a new one.
  const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }).then((reply) => reply.text(), () => "");
  if (page.includes(address) && !ending) say("Another program on this computer connected to the window's debugger, so WebKit disconnected Craidd's. Breakpoints in TypeScript no longer stop. If you did not start that program, stop this session.");
}

function rpc(window, method, params = {}) {
  return new Promise((resolve, reject) => {
    if (window.socket.readyState !== WebSocket.OPEN) return reject(new Error("the window has closed"));
    const id = ++window.requests;
    window.waiting.set(id, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)));
    window.socket.send(JSON.stringify({ id, method: "Target.sendMessageToTarget", params: { targetId: window.target, message: JSON.stringify({ id, method, params }) } }));
  });
}

/** For what Craidd is waiting to show: an answer now, even if Rust is paused. */
function ask(window, method, params) {
  if (rustStop) throw new Error(RUST_IS_PAUSED);
  return Promise.race([rpc(window, method, params), untilRustStops.then(() => { throw new Error(RUST_IS_PAUSED); })]);
}

function receive(window, { id, method, params, ...rest }) {
  if (id) { window.waiting.get(id)?.(rest); window.waiting.delete(id); }
  if (method === "Debugger.scriptParsed") addScript(window, params);
  if (method === "Debugger.globalObjectCleared") forgetScripts(window);
  if (method === "Debugger.paused") void paused(window, params).catch((error) => say(`Window debugger: ${error.message}`));
  if (method === "Debugger.resumed") resumed(window);
}

function forgetScripts(window) { window.scripts.clear(); resumed(window); }

// ── Scripts and Vite's source maps ────────────────────────
/** Vite serves its root folder, which is the project's or, now and then, a folder inside it. */
let served = null;
function fileOf(address) {
  if (!address.startsWith(`${app.url.origin}/`)) return null;
  const name = decodeURIComponent(new URL(address).pathname);
  if (name.startsWith("/@fs/")) return existsSync(name.slice(4)) ? name.slice(4) : null;
  if (name.startsWith("/@") || !WINDOW_FILE.test(name)) return null;
  const folders = served ? [served] : [app.root, ...readdirSync(app.root, { withFileTypes: true })
    .filter((item) => item.isDirectory() && !/^(\.|node_modules$|dist$|src-tauri$)/.test(item.name)).map((item) => path.join(app.root, item.name))];
  const folder = folders.find((item) => existsSync(path.join(item, name)));
  if (folder && !name.startsWith("/node_modules/")) served = folder;
  return folder ? path.join(folder, name) : null;
}

const isLibrary = (file) => file.includes(`${path.sep}node_modules${path.sep}`);

function addScript(window, { scriptId, url = "", sourceMapURL }) {
  const file = url && fileOf(url);
  const script = { id: scriptId, url, file, map: null, ready: null };
  window.scripts.set(scriptId, script);
  if (file) void name(window);
  script.ready = !file || isLibrary(file) ? Promise.resolve() : loadMap(script, sourceMapURL).then(async () => {
    const files = [...new Set([file, ...(script.map?.sources.keys() ?? [])])].filter((item) => wanted.has(item));
    for (const item of files) await bindScript(window, script, item, wanted.get(item).points);
  });
  script.ready = script.ready.catch((error) => say(`${path.basename(url)}: ${error.message}`));
}

async function loadMap(script, address) {
  if (!address) return;
  const text = address.startsWith("data:") ? inlineMap(address) : await (await fetch(new URL(address, script.url))).text();
  const map = readMap(JSON.parse(text), path.dirname(script.file));
  if (map.sources.size) script.map = map;
}

// ── Breakpoints ───────────────────────────────────────────
/** Real path -> the path Craidd uses, and its breakpoints. */
const wanted = new Map();
let pointId = WINDOW_IDS;

/** Vite adds a new `?t=` to a file's address each time it changes, so a breakpoint covers them all. */
const everyVersion = (url) => { const address = url.split("?")[0]; return { address, urlRegex: `^${address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\?.*)?$` }; };

/** One change to a window's breakpoints at a time: a breakpoint can be removed only once WebKit has answered that it is set. */
const inWindow = (window, work) => (window.binding = window.binding.then(work, work));

const bindScript = (window, script, file, points) => inWindow(window, () => bind(window, script, file, points));

async function bind(window, script, file, points) {
  const replaced = () => wanted.get(file)?.points !== points;
  const { address, urlRegex } = everyVersion(script.url);
  for (const point of points) {
    if (replaced()) return;
    const position = script.map ? generatedOf(script.map, file, point.line) : { lineNumber: point.line - 1, columnNumber: 0 };
    const remotes = point.remotes.get(window) ?? new Map();
    point.remotes.set(window, remotes);
    const held = remotes.get(address);
    if (held && position && held.lineNumber === position.lineNumber && held.columnNumber === position.columnNumber) continue;
    if (held?.id) await rpc(window, "Debugger.removeBreakpoint", { breakpointId: held.id }).catch(() => {});
    remotes.delete(address);
    if (replaced()) return;
    if (!position) continue;
    remotes.set(address, position);
    await rpc(window, "Debugger.setBreakpointByUrl", { urlRegex, ...position, options: { condition: point.condition ?? "" } }).then(({ breakpointId }) => { position.id = breakpointId; }, (error) => {
      // Two source lines can share one place in the code. The first breakpoint already stops there.
      remotes.delete(address);
      if (point.remotes.get(window) === remotes && !/already exists/i.test(error.message)) say(`${path.basename(file)}:${point.line}: ${error.message}`);
    });
  }
}

/** The newest version of the file the window has loaded, or the address Vite will serve it from. */
async function bindFile(window, file, points) {
  const loaded = [...window.scripts.values()];
  await Promise.all(loaded.map((script) => script.ready));
  const script = loaded.findLast((item) => item.file === file || item.map?.sources.has(file));
  if (script) return bindScript(window, script, file, points);
  const folder = [served, app.root].find((item) => item && file.startsWith(item + path.sep));
  if (!folder || isLibrary(file)) return undefined;
  const url = new URL(path.relative(folder, file).split(path.sep).map(encodeURIComponent).join("/"), `${app.url.origin}/`).href;
  const code = await fetch(url).then((reply) => (reply.ok && /javascript/.test(reply.headers.get("content-type")) ? reply.text() : ""), () => "");
  if (!code) return undefined;
  const early = { url, file, map: null };
  await loadMap(early, /\/\/# sourceMappingURL=(\S+)\s*$/.exec(code)?.[1]);
  return bindScript(window, early, file, points);
}

let queue = Promise.resolve();
const inTurn = (work) => (queue = queue.then(work, work));

async function setBreakpoints({ source, breakpoints = [] }) {
  const file = await realpath(source.path).catch(() => source.path);
  const old = wanted.get(file)?.points ?? [];
  const points = breakpoints.map(({ line, condition }) => ({ id: ++pointId, line, condition, remotes: new Map() }));
  wanted.set(file, { given: source.path, points });
  // Craidd is answered at once: while Rust is paused the window can't be told yet, and will be when Rust runs.
  void inTurn(async () => {
    // Before the new ones: WebKit knows a breakpoint by its place, so an old one there would keep the new one out.
    for (const window of windows.values()) await inWindow(window, async () => {
      for (const { remotes } of old) for (const { id } of remotes.get(window)?.values() ?? []) await rpc(window, "Debugger.removeBreakpoint", { breakpointId: id }).catch(() => {});
    });
    const [any] = windows.values();
    for (const point of any?.target ? points.filter(({ condition }) => condition) : []) {
      const { result, message } = await rpc(any, "Runtime.parse", { source: `(${point.condition}\n)` }).catch(() => ({}));
      if (result && result !== "none") say(`${path.basename(file)}:${point.line}: the condition "${point.condition}" is not valid JavaScript, so this breakpoint never stops. ${message ?? ""}`);
    }
    for (const window of windows.values()) if (window.target) await bindFile(window, file, points).catch((error) => say(`${path.basename(file)}: ${error.message}`));
  });
  return { breakpoints: points.map(({ id, line }) => ({ id, line, verified: true })) };
}

// ── Stopping and stepping ─────────────────────────────────
let nextId = WINDOW_IDS;
const frameIds = new Map();
const references = new Map();

/** The page runs again: the user let it, or it was reloaded or closed under a stop. */
function resumed(window, asked = false) {
  const wasPaused = window.frames.length > 0;
  window.frames = [];
  for (const table of [frameIds, references]) for (const [id, item] of table) if (item.window === window) table.delete(id);
  if (!wasPaused || ending) return;
  event("continued", { threadId: window.id, allThreadsContinued: false });
  // Craidd now takes everything for running, whichever window it showed, so what is still paused has to say so again.
  shown = null;
  if (rustStop) sendText(process.stdout, JSON.stringify(rustStop));
  else if (asked) remind();
  else showPaused();
}

function where(window, { scriptId, lineNumber, columnNumber = 0 }) {
  const script = window.scripts.get(scriptId);
  if (!script) return {};
  const original = script.map && originalOf(script.map, lineNumber, columnNumber);
  if (original) return original;
  return { file: script.file, name: script.url || "evaluated code", line: lineNumber + 1, column: columnNumber + 1, unmapped: !!script.map };
}

const isProgram = (window, frame) => { const { file } = where(window, frame.location); return !!file && !isLibrary(file); };

function stoppedAt(window) { shown = window; event("stopped", { reason: window.reason, threadId: window.id, allThreadsStopped: false }); }

async function paused(window, { reason, data, callFrames }) {
  await Promise.all([...new Set(callFrames.map((frame) => frame.location.scriptId))].map((id) => window.scripts.get(id)?.ready));
  const { step } = window;
  const failed = /exception|assert/i.test(reason);
  // WebKit also names a step that ends after an await for the last breakpoint, so the place decides.
  const top = where(window, callFrames[0].location);
  const hit = reason === "DebuggerStatement" || (reason === "Breakpoint" && (!step || !!wanted.get(top.file)?.points.some(({ line }) => line === top.line)));
  const own = callFrames.findIndex((frame) => isProgram(window, frame));
  if (own < 0 && !failed) {
    // Only the framework or Tauri is running: a step has left the program, or Pause has not reached it yet.
    if (window.pausing && window.left-- > 0) return rpc(window, "Debugger.stepInto");
    if (!window.pausing) { window.step = null; return rpc(window, "Debugger.resume"); }
  }
  if (step && !hit && !failed) {
    if (own > 0 && step.left-- > 0) return rpc(window, "Debugger.stepOut");
    // A step that stays on the same source line, or lands in code the compiler added, isn't a step to the user.
    if ((top.unmapped || (top.file === step.file && top.line === step.line && callFrames.length === step.depth)) && step.left-- > 0) return rpc(window, step.method);
  }
  window.frames = callFrames.slice(Math.max(own, 0));
  if (failed) say(`The window stopped on an uncaught error: ${firstLine(data?.description ?? String(data?.value ?? "unknown"))}`);
  window.reason = failed ? "exception" : hit ? "breakpoint" : step ? "step" : window.pausing ? "pause" : "breakpoint";
  window.step = null;
  window.pausing = false;
  if (!rustStop) stoppedAt(window); // Otherwise when Rust runs again.
  return undefined;
}

const windowOf = (id) => {
  const window = [...windows.values()].find((item) => item.id === id);
  if (!window) throw new Error("this window has closed");
  return window;
};

function rustThread() {
  const { threadId } = rustStop.body;
  return `"${rustThreads.find(({ id }) => id === threadId)?.name ?? "Thread"} #${threadId}"`;
}

/** With Rust paused this waits in the window's queue, and takes effect when Rust runs. */
async function run({ threadId }, method, stepping) {
  const window = windowOf(threadId);
  if (!rustStop) await Promise.race([queue, untilRustStops]); // Breakpoints changed just before count.
  if (!window.frames.length) throw new Error(rustStop ? `this window is not paused, Rust is: choose ${rustThread()} in Threads to continue it` : "this window is running");
  window.step = stepping ? { ...where(window, window.frames[0].location), depth: window.frames.length, method, left: MAX_SAME_LINE_STEPS } : null;
  resumed(window, true);
  void rpc(window, method).catch(() => {});
  return { allThreadsContinued: false };
}

function frameOf(id) {
  const found = frameIds.get(id);
  if (!found) throw new Error("the window has moved on from this stack frame");
  return found;
}

// ── Values ────────────────────────────────────────────────
/** WebKit's own bookkeeping for async functions, and names Vite adds. */
const HIDDEN = /^(\d+|arguments|__vite__.*)$/;
const refer = (window, values, scope) => { references.set(++nextId, { window, values, ...scope }); return nextId; };
const variable = (window, name, value) => ({ name, value: show(value), type: value?.subtype ?? value?.type ?? "undefined",
  variablesReference: value?.objectId ? refer(window, [value]) : 0 });

/** WebKit gives a function two scopes of its own, one for its parameters, after the blocks around the current line. */
function scopesOf({ scopeChain, this: self }) {
  const chain = scopeChain.filter(({ type, empty }) => type !== "global" && !(empty && type === "globalLexicalEnvironment"));
  const first = chain.findIndex(({ type }) => type === "closure");
  const own = first < 0 ? chain.length : first + (chain[first + 1]?.type === "closure" && chain[first + 1].name === chain[first].name ? 2 : 1);
  const scopes = chain.slice(own).filter(({ empty }) => !empty)
    .map(({ type, object, name }) => ({ name: type === "globalLexicalEnvironment" ? "Script" : name ? `Closure (${name})` : "Closure", objects: [object] }));
  return [{ name: "Local", objects: chain.slice(0, own).map(({ object }) => object), self: !self || self.type === "undefined" ? null : self }, ...scopes];
}

// ── Requests about a window ───────────────────────────────
const handlers = {
  setBreakpoints,
  stackTrace({ threadId, startFrame = 0, levels = 0 }) {
    const window = windowOf(threadId);
    if (!window.frames.length) throw new Error(rustStop ? "This window was running when Rust paused, so there is nothing to show for it. It goes on when Rust does." : "this window is running");
    const shown = window.frames.slice(startFrame, levels ? startFrame + levels : undefined);
    return { totalFrames: window.frames.length, stackFrames: shown.map((frame) => {
      const { file, name, line, column } = where(window, frame.location);
      const known = file && (wanted.get(file)?.given ?? file);
      frameIds.set(++nextId, { window, frame });
      return { id: nextId, name: frame.functionName || "(anonymous)", line: line ?? 0, column: column ?? 0,
        source: known ? { name: path.basename(known), path: known } : { name: name ?? "unknown" } };
    }) };
  },
  scopes({ frameId }) {
    const { window, frame } = frameOf(frameId);
    return { scopes: scopesOf(frame).map(({ name, objects, self }) => ({ name, variablesReference: refer(window, objects, { self, inScope: true }), expensive: false })) };
  },
  async variables({ variablesReference }) {
    const item = references.get(variablesReference);
    if (!item) throw new Error("the window has moved on from this value");
    const { window, values, self, inScope } = item;
    const found = new Map();
    let more = 0;
    for (const { objectId, description } of values) {
      const { properties = [], internalProperties = [] } = await ask(window, "Runtime.getProperties", { objectId, ownProperties: true, fetchStart: 0, fetchCount: MAX_CHILDREN, generatePreview: true });
      const size = Number(/\((\d+)\)$/.exec(description ?? "")?.[1] ?? 0);
      if (size > MAX_CHILDREN) more += size - MAX_CHILDREN;
      for (const part of [...properties, ...internalProperties.filter(({ name }) => /^(status|result|entries)$/.test(name))].slice(0, MAX_CHILDREN)) {
        if (part.name !== "__proto__" && !(inScope && HIDDEN.test(part.name)) && !found.has(part.name)) found.set(part.name, part);
      }
    }
    const variables = [...found.values()].map((part) => (part.get && !part.value ? { name: part.name, value: "(getter)", type: "getter", variablesReference: 0 } : variable(window, part.name, part.value)));
    if (self) variables.push(variable(window, "this", self));
    if (more) variables.push({ name: "…", value: `${more} more not shown`, type: "", variablesReference: 0 });
    return { variables };
  },
  async evaluate({ expression, frameId, context }) {
    const { window, frame } = frameOf(frameId);
    // WebKit can't promise that an expression changes nothing, so a hover reads names and members only.
    if (context === "hover" && !/^[\w$]+(\??\.[\w$]+|\[\d+\])*$/.test(expression.trim())) throw new Error("hovering shows names and their members only; use Watch for other expressions");
    const { result, wasThrown } = await ask(window, "Debugger.evaluateOnCallFrame",
      { callFrameId: frame.callFrameId, expression, generatePreview: true, doNotPauseOnExceptionsAndMuteConsole: true });
    if (wasThrown) throw new Error(firstLine(result.description ?? String(result.value)));
    const { value, type, variablesReference } = variable(window, "", result);
    return { result: value, type, variablesReference };
  },
  continue: (args) => run(args, "Debugger.resume", false),
  next: (args) => run(args, "Debugger.stepOver", true),
  stepIn: (args) => run(args, "Debugger.stepInto", true),
  stepOut: (args) => run(args, "Debugger.stepOut", true),
  async pause({ threadId }) { const window = windowOf(threadId); window.pausing = true; window.left = 300; void rpc(window, "Debugger.pause").catch(() => {}); },
};
