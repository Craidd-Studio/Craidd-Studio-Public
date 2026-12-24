// Craidd's debug adapter for Node programs. It speaks the Debug Adapter Protocol
// (DAP) over standard input and output, and V8's inspector protocol to the program.
// It runs on the user's own Node and needs nothing installed.
// Design: docs/feats/debugging/design-typescript-debugging.md
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { createConnection } from "node:net";
import { constants } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const THREAD = 1;
const MAX_CHILDREN = 1000;
const MAX_TEXT = 1000;
const MAX_SAME_LINE_STEPS = 50;
const MAX_STEPS_IN_NODE = 3000;

// ── DAP transport ─────────────────────────────────────────
let sequence = 0;
function emit(message) {
  const body = Buffer.from(JSON.stringify({ seq: ++sequence, ...message }));
  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
}
const event = (name, body = {}) => emit({ type: "event", event: name, body });
const say = (text) => event("output", { category: "console", output: `${text}\n` });

let input = Buffer.alloc(0);
process.stdin.on("data", (data) => {
  input = Buffer.concat([input, data]);
  for (;;) {
    const end = input.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(input.subarray(0, end))[1]);
    if (input.length < end + 4 + length) return;
    const message = JSON.parse(input.subarray(end + 4, end + 4 + length));
    input = input.subarray(end + 4 + length);
    void answer(message);
  }
});
process.stdin.on("end", () => void endProgram().then(() => process.exit(0)));

async function answer({ seq, command, arguments: args }) {
  const reply = (body) => emit({ type: "response", request_seq: seq, command, ...body });
  try {
    const handler = Object.hasOwn(handlers, command) ? handlers[command] : null;
    if (!handler) throw new Error("not supported");
    reply({ success: true, body: (await handler(args ?? {})) ?? {} });
    if (command === "disconnect") process.exit(0);
  } catch (error) {
    reply({ success: false, message: error.message });
  }
}

/** Breakpoint changes run one at a time, so a quick second edit can't overtake the first. */
let queue = Promise.resolve();
const inTurn = (work) => (queue = queue.then(work, work));

// ── The program ───────────────────────────────────────────
let child = null;
let childEnded = null;
let started = false; // The program's own code may run.
let ended = false;

const LOADER_FLAGS = ["--import", "--loader", "--experimental-loader", "-r", "--require", "--experimental-strip-types", "--experimental-transform-types"];
/** Node options whose value may be the next argument, so it isn't taken for the program. */
const VALUE_FLAGS = new Set([...LOADER_FLAGS.slice(0, 5), "-C", "--conditions", "-e", "--eval", "-p", "--print", "-pe", "--input-type",
  "--env-file", "--env-file-if-exists", "--title", "--watch-path", "--inspect-port", "--debug-port", "--inspect-publish-uid", "--test-name-pattern"]);

/** Split `node` arguments at the program, leaving out options a debug run can't use. */
function readArguments(args) {
  const options = [];
  const dropped = [];
  let index = 0;
  for (; index < args.length && args[index].startsWith("-") && args[index] !== "--" && args[index] !== "-"; index++) {
    const [name] = args[index].split("=");
    const taken = VALUE_FLAGS.has(name) && !args[index].includes("=") && index + 1 < args.length ? [args[index], args[++index]] : [args[index]];
    (/^--(inspect|debug-port|watch)/.test(name) ? dropped : options).push(...taken);
  }
  const rest = args.slice(index);
  return { options, dropped, rest, program: rest[0] === "--" ? rest[1] : rest[0] };
}

/** Why this Node can't run the program as it is, or null. */
function refusal(program, options) {
  if (!program || options.some((option) => LOADER_FLAGS.includes(option.split("=")[0]))) return null;
  const compile = "compile it with source maps and debug the JavaScript (your breakpoints in the TypeScript file still work)";
  if (/\.[jt]sx$/i.test(program)) return `Node cannot run ${path.extname(program)} files. To debug ${program}, ${compile}.`;
  if (/\.[cm]?ts$/i.test(program) && !process.features.typescript) {
    return `Node ${process.versions.node} is too old to run ${program} directly. Use Node 22.18 or later, or ${compile}.`;
  }
  return null;
}

/** Whole lines, with a short wait for the end of a partial one. */
function lines(stream, category, keep = () => true) {
  let held = "";
  let timer = null;
  const send = (text) => { if (text) event("output", { category, output: text }); };
  const flush = () => { clearTimeout(timer); send(held); held = ""; };
  stream.setEncoding("utf8");
  stream.on("data", (data) => {
    clearTimeout(timer);
    const all = (held + data).split("\n");
    held = all.pop();
    send(all.filter(keep).map((line) => `${line}\n`).join(""));
    if (held) timer = setTimeout(flush, 100);
  });
  return flush;
}

async function launch({ cwd, args = [], env = {} }) {
  const { options, dropped, rest, program } = readArguments(args);
  if (!rest.length && !options.length) throw new Error("The configuration names no program. Its command needs to look like: node src/main.ts");
  const why = refusal(program, options);
  if (why) throw new Error(why);
  if (dropped.length) say(`Left out while debugging: ${dropped.join(" ")}`);
  const environment = { ...process.env, ...env };
  if (environment.NODE_OPTIONS) environment.NODE_OPTIONS = environment.NODE_OPTIONS.replace(/(^|\s)--(inspect|debug-port)\S*/g, " ").trim();

  // Port 0 is a random free port on this machine only. The address also holds a random
  // identifier; publishing it to stderr alone keeps it off the port's own HTTP listing.
  child = spawn(process.execPath, ["--inspect-wait=127.0.0.1:0", "--inspect-publish-uid=stderr", ...options, ...rest],
    { cwd, env: environment, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  event("process", { name: program ?? "node", systemProcessId: child.pid, isLocalProcess: true, startMethod: "launch" });

  let found;
  const address = new Promise((resolve) => { found = resolve; });
  // Node's own notices about the debugger, each once; it says it is ending, with its help line again, only at times.
  const help = /^For help, see: https:\/\/nodejs\.org\//;
  const notices = [/^Debugger listening on (ws:\/\/\S+)$/, help, /^Debugger attached\.$/, /^Waiting for the debugger to disconnect\.\.\.$/, /^Debugger ending on ws:\/\/\S+$/, help];
  const flushes = [lines(child.stdout, "stdout"), lines(child.stderr, "stderr", (line) => {
    const index = notices.findIndex((notice) => notice.test(line));
    if (index < 0) return true;
    const [notice] = notices.splice(index, 1);
    const match = notice.exec(line);
    if (match[1]) found(match[1]);
    return false;
  })];
  childEnded = new Promise((resolve) => child.once("exit", (code, signal) => {
    // A process the program left behind can hold its output open, so the wait is short.
    const closed = new Promise((done) => child.once("close", done));
    void Promise.race([closed, new Promise((done) => setTimeout(done, 300))]).then(() => {
      for (const flush of flushes) flush();
      finish(code, signal);
      resolve(null);
    });
  }));

  const url = await Promise.race([address, childEnded]);
  if (!url) return; // Node refused to start and has said why.
  if (new URL(url).hostname !== "127.0.0.1") {
    await endProgram();
    throw new Error("The program's Node options open the debugger to other computers. Remove --inspect from them and start again.");
  }
  await connect(url);
  event("initialized");
}

function finish(code, signal) {
  if (ended) return;
  ended = true;
  const missed = [...wanted.values()].flatMap(({ given, points }) => points.filter((point) => !point.bound).map((point) => `${path.basename(given)}:${point.line}`));
  if (started && missed.length) {
    say(`Breakpoints that never matched any running code: ${missed.join(", ")}. If this TypeScript is compiled, build it with "sourceMap": true.`);
  }
  say(signal ? `The program was ended by ${signal}.` : `The program exited with code ${code}.`);
  event("exited", { exitCode: signal ? 128 + (constants.signals[signal] ?? 0) : code });
  event("terminated");
}

/** Ends the program and waits for it, so its port is closed before the session is. */
async function endProgram() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  const alreadyEnded = ended;
  ended = true;
  // A paused program must not run on past the line it stopped at, so it gets no chance to tidy up.
  child.kill(frames.length ? "SIGKILL" : "SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), 500);
  await gone;
  clearTimeout(force);
  if (!alreadyEnded) event("terminated");
}

// ── V8's inspector ────────────────────────────────────────
let inspector = null;
let requestId = 0;
const waiting = new Map();

const FRAME = 60_000;
/**
 * A WebSocket client for Node's inspector. Node sends a reply and the events after it as separate small packets, and
 * TCP holds each one until the last was acknowledged, which this end delays by 40 ms: seconds in all, for a program of
 * many files. Sending anything acknowledges at once. So a message to Node is opened as soon as something arrives and
 * padded with spaces, which JSON ignores, until there is something to say.
 */
function openInspector(url, onMessage, onClose) {
  const { hostname, port, pathname } = new URL(url);
  const socket = createConnection({ host: hostname, port: Number(port), noDelay: true });
  let room = 0; // What is left of the message being sent.
  let held = [], size = 0, needed = 1, upgraded = false;
  const open = () => {
    const header = Buffer.alloc(8); // Text, masked with zeros, 16-bit length.
    header.writeUInt32BE(0x81fe * 0x10000 + FRAME);
    room = FRAME;
    return header;
  };
  const send = (text) => {
    const parts = room ? [] : [open()];
    const body = Buffer.from(text);
    if (body.length > room) throw new Error("the request is too long");
    parts.push(body, Buffer.alloc(room - body.length, " "));
    room = 0;
    socket.write(Buffer.concat(parts));
  };
  const acknowledge = () => {
    if (!room) return socket.write(open());
    if (room < FRAME / 2) return send(`{"id":0,"method":"Runtime.getIsolateId"}`);
    room--;
    return socket.write(" ");
  };
  /** Take one whole message off the front of what has arrived, or say how much more is needed. */
  const take = (all) => {
    if (!upgraded) {
      const end = all.indexOf("\r\n\r\n");
      return end < 0 ? { needed: all.length + 1 } : { end: end + 4, text: all.toString("latin1", 0, end) };
    }
    const short = all[1] & 127;
    const start = short === 127 ? 10 : short === 126 ? 4 : 2;
    if (all.length < start) return { needed: start };
    const end = start + (short === 127 ? Number(all.readBigUInt64BE(2)) : short === 126 ? all.readUInt16BE(2) : short);
    return all.length < end ? { needed: end } : { end, text: (all[0] & 15) === 1 ? all.toString("utf8", start, end) : null };
  };
  const opened = new Promise((resolve, reject) => {
    socket.on("error", () => reject(new Error("Could not connect to the program's debugger")));
    socket.on("data", (data) => {
      held.push(data);
      size += data.length;
      if (upgraded) acknowledge();
      while (size >= needed) {
        const all = Buffer.concat(held);
        const part = take(all);
        held = [part.end ? all.subarray(part.end) : all];
        size -= part.end ?? 0;
        needed = part.needed ?? (upgraded ? 2 : 1);
        if (!part.end) return;
        if (upgraded) { if (part.text) onMessage(part.text); continue; }
        upgraded = true;
        needed = 2;
        if (part.text.startsWith("HTTP/1.1 101")) resolve(); else reject(new Error("The program's debugger refused the connection"));
      }
    });
  });
  socket.once("close", onClose);
  socket.write(`GET ${pathname} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
    + `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n\r\n`);
  return { opened, send, close: () => socket.destroy() };
}

function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (!inspector) return reject(new Error("the program is no longer connected to the debugger"));
    waiting.set(++requestId, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result)));
    inspector.send(JSON.stringify({ id: requestId, method, params }));
  });
}

/** Child processes and workers copy the program's Node options. With the debugger's own
 *  options among them they would each wait for a debugger that never comes. */
const HIDE_OPTIONS = `Object.defineProperty(process, "execArgv", { configurable: true, enumerable: true, get() {}, set(value) {
  Object.defineProperty(process, "execArgv", { configurable: true, enumerable: true, writable: true,
    value: value.filter((option) => !option.startsWith("--inspect")) }); } }), 0`;

async function connect(url) {
  inspector = openInspector(url, (text) => {
    const message = JSON.parse(text);
    if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); }
    else if (Object.hasOwn(inspectorEvents, message.method)) void inspectorEvents[message.method](message.params);
  }, () => {
    inspector = null;
    for (const settle of waiting.values()) settle({ error: { message: "the program ended" } });
    waiting.clear();
    frames = [];
  });
  await inspector.opened;
  await rpc("NodeRuntime.notifyWhenWaitingForDisconnect", { enabled: true });
  await rpc("NodeWorker.enable", { waitForDebuggerOnStart: false });
  await rpc("Runtime.enable");
  await rpc("Debugger.enable");
  await rpc("Debugger.setPauseOnExceptions", { state: "uncaught" });
  // Each file is held at its first statement for a moment, so breakpoints can be placed through its source map
  // before it runs. V8's own way to do this misses every CommonJS file.
  ({ breakpointId: loadPoint } = await rpc("Debugger.setBreakpointByUrl", { urlRegex: "^file:(?!.*/node_modules/)", lineNumber: 0, columnNumber: 0 }));
  await rpc("Runtime.evaluate", { expression: HIDE_OPTIONS });
}

const inspectorEvents = {
  "Debugger.scriptParsed": (script) => addScript(script),
  "Debugger.breakpointResolved": ({ breakpointId }) => { const point = remotePoints.get(breakpointId); if (point) point.bound = true; },
  "Debugger.paused": (pause) => paused(pause).catch((error) => say(`Debugger: ${error.message}`)),
  "Debugger.resumed": () => { frames = []; references.clear(); },
  "NodeRuntime.waitingForDisconnect": () => inspector?.close(),
  // Workers are not debugged yet, but Node holds each one until it is told to run.
  "NodeWorker.attachedToWorker": async ({ sessionId }) => {
    const send = (id, method, params = {}) => rpc("NodeWorker.sendMessageToWorker", { sessionId, message: JSON.stringify({ id, method, params }) });
    try {
      await send(1, "Runtime.evaluate", { expression: HIDE_OPTIONS });
      await send(2, "Runtime.runIfWaitingForDebugger");
      await rpc("NodeWorker.detach", { sessionId });
    } catch { /* The worker or the program has ended. */ }
  },
};

// ── Scripts and source maps ───────────────────────────────
const scripts = new Map();

function addScript({ scriptId, url, sourceMapURL }) {
  const script = { id: scriptId, url, file: url.startsWith("file:") ? fileURLToPath(url) : null, map: null };
  scripts.set(scriptId, script);
  // Packages often name maps they don't ship, and their code is rarely what is being debugged.
  const mapped = script.file && sourceMapURL && !script.file.includes(`${path.sep}node_modules${path.sep}`);
  script.loading = mapped ? loadMap(script, sourceMapURL)
    .catch((error) => say(`${path.basename(script.file)}: its source map could not be read, so stops show the JavaScript. ${error.message}`)) : Promise.resolve();
  script.ready = script.loading.then(() => (script.map || wanted.has(script.file) ? inTurn(() => bindScript(script)) : undefined));
}

async function loadMap(script, url) {
  let base = path.dirname(script.file);
  let text;
  if (url.startsWith("data:")) {
    const comma = url.indexOf(",");
    text = /;base64/.test(url.slice(0, comma)) ? Buffer.from(url.slice(comma + 1), "base64").toString() : decodeURIComponent(url.slice(comma + 1));
  } else if (/^[a-z][a-z\d+.-]+:/i.test(url) && !url.startsWith("file:")) {
    return;
  } else {
    const file = fileURLToPath(new URL(url, script.url));
    text = await readFile(file, "utf8");
    base = path.dirname(file);
  }
  const map = readMap(JSON.parse(text), base);
  if (!map.sources.size) return;
  script.map = map;
  const built = statSync(script.file).mtimeMs;
  const newer = [...map.sources.keys()].filter((file) => file !== script.file && statSync(file).mtimeMs > built);
  if (newer.length) say(`${newer.map((file) => path.basename(file)).join(", ")} changed after ${path.basename(script.file)} was built. Build again, or stops can show the wrong lines.`);
}

const DIGITS = new Map([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map((letter, value) => [letter, value]));

/** `entries` are [line, column, file, source line, source column], in generated order and zero-based.
 *  Sources that aren't on disk are left out, so their code is shown as JavaScript. */
function readMap(raw, base) {
  const entries = [];
  const sources = new Map();
  for (const { offset, map } of raw.sections ?? [{ offset: { line: 0, column: 0 }, map: raw }]) {
    const files = map.sources.map((source) => {
      const name = (map.sourceRoot ? `${map.sourceRoot.replace(/\/$/, "")}/` : "") + (source ?? "");
      if (/^[a-z][a-z\d+.-]+:/i.test(name) && !name.startsWith("file:")) return null;
      const file = name.startsWith("file:") ? fileURLToPath(name) : path.resolve(base, name);
      return source && existsSync(file) ? file : null;
    });
    let source = 0, sourceLine = 0, sourceColumn = 0;
    map.mappings.split(";").forEach((row, index) => {
      let column = index === 0 ? offset.column : 0;
      for (const segment of row ? row.split(",") : []) {
        const values = [];
        let value = 0, shift = 0;
        for (const letter of segment) {
          const digit = DIGITS.get(letter);
          value |= (digit & 31) << shift;
          if (digit & 32) { shift += 5; continue; }
          values.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = shift = 0;
        }
        column += values[0];
        if (values.length > 3) { source += values[1]; sourceLine += values[2]; sourceColumn += values[3]; }
        const file = values.length > 3 ? files[source] : null;
        const entry = [index + offset.line, column, file, sourceLine, sourceColumn];
        entries.push(entry);
        if (file) sources.has(file) ? sources.get(file).push(entry) : sources.set(file, [entry]);
      }
    });
  }
  return { entries, sources };
}

/** The source position a generated one came from, or null. */
function originalOf({ entries }, line, column) {
  let low = 0, high = entries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (entries[middle][0] < line || (entries[middle][0] === line && entries[middle][1] <= column)) low = middle + 1; else high = middle;
  }
  const entry = entries[low - 1];
  return entry?.[2] ? { file: entry[2], line: entry[3] + 1, column: entry[4] + 1 } : null;
}

/** Where a source line starts in the generated code, moving down to the next line that has any. */
function generatedOf({ sources }, file, line) {
  let best = null;
  for (const entry of sources.get(file) ?? []) {
    if (entry[3] >= line - 1 && (!best || entry[3] < best[3])) best = entry;
  }
  return best && { lineNumber: best[0], columnNumber: best[1] };
}

// ── Breakpoints ───────────────────────────────────────────
/** Real path -> the path Craidd uses, and its breakpoints. */
const wanted = new Map();
const remotePoints = new Map();
let pointId = 0;

async function place(point, url, position) {
  if (point.remotes.has(url)) return;
  try {
    const { breakpointId, locations } = await rpc("Debugger.setBreakpointByUrl", { url, ...position, condition: point.condition ?? "" });
    point.remotes.set(url, breakpointId);
    remotePoints.set(breakpointId, point);
    point.locations.push(...locations);
    if (locations.length) point.bound = true;
  } catch (error) {
    // Two source lines can share one place in the code. The first breakpoint already stops there.
    if (/already exists/.test(error.message)) point.bound = true; else say(`Breakpoint on line ${point.line}: ${error.message}`);
  }
}

async function remove(point, url) {
  const breakpointId = point.remotes.get(url);
  point.remotes.delete(url);
  if (!breakpointId) return;
  remotePoints.delete(breakpointId);
  await rpc("Debugger.removeBreakpoint", { breakpointId }).catch(() => {});
}

async function bindScript(script) {
  if (!script.map) {
    for (const point of wanted.get(script.file)?.points ?? []) await place(point, script.url, { lineNumber: point.line - 1, columnNumber: 0 });
    return;
  }
  for (const file of script.map.sources.keys()) {
    for (const point of wanted.get(file)?.points ?? []) {
      // Node compiled this file itself: the place chosen before it was loaded used the wrong lines.
      if (file === script.file && !point.mapped) await remove(point, script.url);
      const position = generatedOf(script.map, file, point.line);
      if (position) await place(point, script.url, position);
      if (file === script.file) point.mapped = true;
    }
  }
}

async function setBreakpoints({ source, breakpoints = [] }) {
  const file = await realpath(source.path).catch(() => source.path);
  for (const point of wanted.get(file)?.points ?? []) for (const url of [...point.remotes.keys()]) await remove(point, url);
  const points = breakpoints.map(({ line, condition }) => ({ id: ++pointId, line, condition, remotes: new Map(), locations: [], bound: false, mapped: false }));
  wanted.set(file, { given: source.path, points });
  for (const point of points.filter((item) => item.condition)) {
    const { exceptionDetails } = await rpc("Runtime.compileScript", { expression: `(${point.condition}\n)`, sourceURL: "", persistScript: false });
    if (exceptionDetails) say(`${path.basename(source.path)}:${point.line}: the condition "${point.condition}" is not valid JavaScript, so this breakpoint never stops. ${firstLine(exceptionDetails.exception?.description)}`);
  }
  const loaded = [...scripts.values()];
  await Promise.all(loaded.map((script) => script.loading));
  if (!loaded.some((script) => script.file === file)) {
    // Not loaded yet: its address is known, so the breakpoint is in place before any of it runs.
    for (const point of points) await place(point, pathToFileURL(file).href, { lineNumber: point.line - 1, columnNumber: 0 });
  }
  for (const script of loaded) if (script.file === file || script.map?.sources.has(file)) await bindScript(script);
  return { breakpoints: points.map(({ id, line, bound }) => ({ id, line, verified: bound })) };
}

// ── Stopping and stepping ─────────────────────────────────
let frames = [];
let frameBase = 0;
let step = null;
let pausing = false;
let stepsInNode = 0;
let loadPoint = null; // V8's id for the breakpoint that holds each file as it loads.

function where({ scriptId, lineNumber, columnNumber = 0 }) {
  const script = scripts.get(scriptId);
  if (!script) return {};
  const original = script.map && originalOf(script.map, lineNumber, columnNumber);
  if (original) return original;
  return { file: script.file, name: script.url || "evaluated code", line: lineNumber + 1, column: columnNumber + 1, unmapped: !!script.map };
}

const isProgram = (frame) => !!scripts.get(frame.location.scriptId)?.file;
const samePlace = (a, b) => a.scriptId === b.scriptId && a.lineNumber === b.lineNumber && (a.columnNumber ?? 0) === (b.columnNumber ?? 0);

/** A breakpoint placed while the program was already held at that very statement is not hit by V8. */
async function placedHere({ location, callFrameId }) {
  for (const point of [...wanted.values()].flatMap(({ points }) => points)) {
    if (!point.locations.some((place) => samePlace(place, location))) continue;
    if (!point.condition) return true;
    const { result, exceptionDetails } = await rpc("Debugger.evaluateOnCallFrame", { callFrameId, expression: `!!(${point.condition}\n)`, silent: true });
    if (!exceptionDetails && result.value) return true;
  }
  return false;
}

/**
 * Let the program run on to where a step should end, when V8 can't be asked to: holding a file as it loads ends
 * V8's step, and its way out of Node's own code can lose it. The step ends on another line of the same function,
 * or in the function that called it.
 */
async function finishStep() {
  if (!step.points.length) {
    for (const frame of [step.frame, step.caller].filter(Boolean)) {
      const end = frame.scopeChain.find((scope) => scope.type === "local" || scope.type === "module")?.endLocation;
      const { locations } = await rpc("Debugger.getPossibleBreakpoints", { start: frame.functionLocation, end, restrictToFunction: true });
      for (const location of locations) {
        if (frame === step.frame && where(location).line === step.line) continue;
        const placed = await rpc("Debugger.setBreakpoint", { location }).catch(() => null);
        if (placed) step.points.push(placed.breakpointId);
      }
    }
  }
  return rpc("Debugger.resume");
}

async function endStep() {
  const { points = [] } = step ?? {};
  step = null;
  for (const breakpointId of points) await rpc("Debugger.removeBreakpoint", { breakpointId });
}

async function paused({ reason, data, callFrames, hitBreakpoints = [] }) {
  const reasons = reason === "ambiguous" ? data.reasons.map((item) => item.reason) : [reason];
  const [top] = callFrames;
  await Promise.all([...new Set(callFrames.map((frame) => frame.location.scriptId))].map((id) => scripts.get(id)?.ready));
  let hit = hitBreakpoints.some((id) => remotePoints.has(id));
  const failed = !hit && (reasons.includes("exception") || reasons.includes("promiseRejection"));
  if (hitBreakpoints.includes(loadPoint) && !hit && !failed) {
    // In a file that only declares functions, V8 puts the holding point in the first of them.
    const loading = !top.functionLocation?.lineNumber && !top.functionLocation?.columnNumber;
    if (loading) hit = await placedHere(top);
    if (!hit && !pausing) {
      if (!step) return rpc("Debugger.resume");
      if (loading || step.method !== "Debugger.stepInto") return finishStep();
    }
  }
  const own = callFrames.findIndex(isProgram);
  if (own < 0) {
    // Only Node's own code is running. An error there is one Node is about to report, a step has left
    // the program's code, and a pause goes on to the next code of the program's that runs.
    if (pausing && stepsInNode++ < MAX_STEPS_IN_NODE) return rpc("Debugger.stepInto");
    if (!pausing) { await endStep(); return rpc("Debugger.resume"); }
  }
  const at = where(top.location);
  const stepped = step && !hit && !failed;
  if (stepped) {
    // Into Node's own code, or into the same function called again by code the step passes over.
    if (own > 0 || (step.points.length && callFrames.length > step.depth)) return finishStep();
    // A step that stays on the same source line, or lands in code the compiler added, isn't a step to the user.
    if ((at.unmapped || (at.file === step.file && at.line === step.line && callFrames.length === step.depth)) && step.left-- > 0) return rpc(step.method);
  }
  // Node's own code on top of the program's is where it was called from, to the user.
  frames = callFrames.slice(Math.max(own, 0));
  frameBase += 10_000;
  if (failed) say(`Stopped on an uncaught error: ${firstLine(data?.description ?? String(data?.value ?? "unknown"))}`);
  const why = failed ? "exception" : hit ? "breakpoint" : stepped ? "step" : pausing ? "pause" : "breakpoint";
  await endStep();
  pausing = false;
  event("stopped", { reason: why, threadId: THREAD, allThreadsStopped: true });
}

async function run(method, stepping) {
  if (!frames.length) throw new Error("the program is not paused");
  const [frame, ...callers] = frames;
  step = stepping ? { ...where(frame.location), frame, caller: callers.find(isProgram), depth: frames.length, method, left: MAX_SAME_LINE_STEPS, points: [] } : null;
  await rpc(method);
  event("continued", { threadId: THREAD, allThreadsContinued: true });
  return {};
}

function frameOf(id) {
  const frame = frames[id - frameBase];
  if (!frame) throw new Error("the program has moved on from this stack frame");
  return frame;
}

// ── Values ────────────────────────────────────────────────
const references = new Map();
let referenceId = 0;
const refer = (value) => { references.set(++referenceId, value); return referenceId; };
const firstLine = (text = "") => String(text).split("\n")[0];
const clip = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

function preview({ subtype, overflow, properties, entries, description }) {
  const text = ({ type, subtype: kind, value }) => (type === "string" ? JSON.stringify(value) : type === "function" ? "ƒ" : kind === "null" ? "null" : value);
  if (entries) return `${description} {${entries.map(({ key, value }) => (key ? `${key.type === "string" ? JSON.stringify(key.description) : key.description} => ` : "") + value.description).join(", ")}${overflow ? ", …" : ""}}`;
  const list = properties.map((item) => (subtype === "array" ? text(item) : `${item.name}: ${text(item)}`)).join(", ") + (overflow ? ", …" : "");
  if (subtype === "array") return `${description} [${list}]`;
  return `${description === "Object" ? "" : `${description} `}{${list}}`;
}

function show(value) {
  if (!value) return "undefined";
  if (value.type === "string") return clip(JSON.stringify(value.value));
  if (value.type === "function") return clip(firstLine(value.description));
  if (value.type === "object" && value.subtype !== "null") {
    return clip(["array", undefined, "map", "set"].includes(value.subtype) && value.preview ? preview(value.preview) : firstLine(value.description ?? value.className));
  }
  return clip(String(value.unserializableValue ?? value.value ?? value.description ?? value.subtype ?? value.type));
}

const variable = (name, value) => ({ name, value: show(value), type: value?.subtype ?? value?.type ?? "undefined",
  variablesReference: value?.objectId ? refer([value]) : 0 });

async function children(value) {
  let { objectId } = value;
  const size = Number(/\((\d+)\)$/.exec(value.description ?? "")?.[1] ?? 0);
  if (size > MAX_CHILDREN) {
    const { result } = await rpc("Runtime.callFunctionOn", { objectId, silent: true, arguments: [{ value: MAX_CHILDREN }],
      functionDeclaration: "function (count) { return Array.prototype.slice.call(this, 0, count); }" });
    if (result.objectId) objectId = result.objectId;
  }
  const { result, internalProperties = [] } = await rpc("Runtime.getProperties", { objectId, ownProperties: true, generatePreview: true });
  const list = [...result.filter((item) => item.name !== "__proto__"), ...internalProperties.filter((item) => /^\[\[(Entries|Promise)/.test(item.name))]
    .map((item) => ({ name: item.name, value: item.value, getter: !!item.get && !item.value }));
  const total = Math.max(size, list.length);
  return { list: list.slice(0, MAX_CHILDREN), more: total > MAX_CHILDREN ? total - MAX_CHILDREN : 0 };
}

function scopesOf({ scopeChain, this: self }) {
  const local = [];
  const scopes = [];
  let inside = true; // Until the function's own scope: blocks around the current line.
  for (const { type, object, name } of scopeChain) {
    if (type === "global") continue;
    if (inside && ["block", "local", "catch", "with", "eval"].includes(type)) { local.push(object); inside = type !== "local"; continue; }
    inside = false;
    scopes.push({ name: { closure: name ? `Closure (${name})` : "Closure", module: "Module", script: "Script" }[type] ?? "Outer block", objects: [object] });
  }
  if (local.length) scopes.unshift({ name: "Local", objects: local, self: self?.type === "undefined" ? null : self });
  return scopes;
}

// ── Requests from Craidd ──────────────────────────────────
const handlers = {
  initialize: () => ({ supportsConfigurationDoneRequest: true, supportsConditionalBreakpoints: true, supportsEvaluateForHovers: true }),
  launch,
  setBreakpoints: (args) => inTurn(() => setBreakpoints(args)),
  configurationDone: () => inTurn(async () => { started = true; await rpc("Runtime.runIfWaitingForDebugger"); }),
  threads: () => ({ threads: [{ id: THREAD, name: "Node main thread" }] }),
  stackTrace({ startFrame = 0, levels = 0 }) {
    const shown = frames.slice(startFrame, levels ? startFrame + levels : undefined);
    return { totalFrames: frames.length, stackFrames: shown.map((frame, index) => {
      const { file, name, line, column } = where(frame.location);
      const known = file && (wanted.get(file)?.given ?? file);
      return { id: frameBase + startFrame + index, name: frame.functionName || "(anonymous)", line: line ?? 0, column: column ?? 0,
        source: known ? { name: path.basename(known), path: known } : { name: name ?? "unknown" } };
    }) };
  },
  scopes: ({ frameId }) => ({ scopes: scopesOf(frameOf(frameId)).map(({ name, objects, self }) => {
    const values = [...objects];
    values.self = self;
    return { name, variablesReference: refer(values), expensive: false };
  }) }),
  async variables({ variablesReference }) {
    const values = references.get(variablesReference);
    if (!values) throw new Error("the program has moved on from this value");
    const found = new Map();
    let more = 0;
    for (const value of values) {
      const part = await children(value);
      more += part.more;
      for (const item of part.list) if (!found.has(item.name)) found.set(item.name, item);
    }
    const variables = [...found.values()].map((item) => (item.getter ? { name: item.name, value: "(getter)", type: "getter", variablesReference: 0 } : variable(item.name, item.value)));
    if (values.self) variables.push(variable("this", values.self));
    if (more) variables.push({ name: "…", value: `${more} more not shown`, type: "", variablesReference: 0 });
    return { variables };
  },
  async evaluate({ expression, frameId, context }) {
    const options = { expression, generatePreview: true, silent: true, throwOnSideEffect: context === "hover" };
    const { result, exceptionDetails } = frames.length
      ? await rpc("Debugger.evaluateOnCallFrame", { callFrameId: (frameId === undefined ? frames[0] : frameOf(frameId)).callFrameId, ...options })
      : await rpc("Runtime.evaluate", options);
    if (exceptionDetails) throw new Error(firstLine(exceptionDetails.exception?.description ?? exceptionDetails.text));
    const { value, type, variablesReference } = variable("", result);
    return { result: value, type, variablesReference };
  },
  continue: () => run("Debugger.resume", false),
  next: () => run("Debugger.stepOver", true),
  stepIn: () => run("Debugger.stepInto", true),
  stepOut: () => run("Debugger.stepOut", true),
  // Takes effect when the program next runs its own code: a waiting program has none to stop in.
  pause: async () => { pausing = true; stepsInNode = 0; await rpc("Debugger.pause"); },
  disconnect: endProgram,
};
