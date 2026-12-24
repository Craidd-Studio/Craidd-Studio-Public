// Craidd's Node debug adapter, driven over the debug protocol against real programs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ADAPTER = fileURLToPath(new URL("../src-tauri/src/commands/node_debug_adapter.mjs", import.meta.url));
const options = { timeout: 30_000 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function project(t, files) {
  // A space and an accent: script addresses are encoded, paths are not.
  const root = await realpath(await mkdtemp(join(tmpdir(), "cnd é ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) { await mkdir(dirname(join(root, name)), { recursive: true }); await writeFile(join(root, name), text); }
  return (name) => join(root, name);
}

/** One debug session. `points` is { file: [line | { line, condition }] }. */
async function debug(t, at, args, points = {}, { env = {}, inherited = {} } = {}) {
  const adapter = spawn(process.execPath, [ADAPTER], { env: { ...process.env, ...inherited } });
  const session = { adapter, events: [], output: "", pid: null };
  t.after(() => { adapter.kill("SIGKILL"); if (session.pid && alive(session.pid)) process.kill(session.pid, "SIGKILL"); });
  const replies = new Map();
  let buffer = Buffer.alloc(0), seq = 0, wake = () => {};
  adapter.stderr.on("data", (data) => { session.output += `[adapter] ${data}`; });
  adapter.stdout.on("data", (data) => {
    buffer = Buffer.concat([buffer, data]);
    for (;;) {
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) break;
      const length = Number(/(\d+)/.exec(buffer.subarray(0, end))[1]);
      if (buffer.length < end + 4 + length) break;
      const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length));
      buffer = buffer.subarray(end + 4 + length);
      if (message.type === "response") replies.get(message.request_seq)(message);
      else if (message.event === "output") session.output += message.body.output;
      else session.events.push({ name: message.event, body: message.body ?? {} });
      if (message.event === "process") session.pid = message.body.systemProcessId;
    }
    wake();
  });
  session.post = (command, body = {}) => new Promise((resolve) => {
    replies.set(++seq, resolve);
    const text = Buffer.from(JSON.stringify({ seq, type: "request", command, arguments: body }));
    adapter.stdin.write(`Content-Length: ${text.length}\r\n\r\n`); adapter.stdin.write(text);
  });
  session.send = async (command, body) => {
    const reply = await session.post(command, body);
    if (!reply.success) throw new Error(`${command}: ${reply.message}`);
    return reply.body;
  };
  session.next = async (...names) => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const index = session.events.findIndex((event) => names.includes(event.name));
      if (index >= 0) return session.events.splice(0, index + 1).at(-1);
      if (Date.now() > deadline) throw new Error(`no ${names} event. Output:\n${session.output}`);
      await Promise.race([new Promise((resolve) => { wake = resolve; }), sleep(200)]);
    }
  };
  session.set = (file, lines) => session.send("setBreakpoints", { source: { path: file.startsWith("/") ? file : at(file) }, breakpoints: lines.map((item) => (typeof item === "number" ? { line: item } : item)) });
  session.frames = async () => (await session.send("stackTrace", { threadId: 1, startFrame: 0, levels: 20 })).stackFrames;
  /** `file:line` of the next stop, or `exit N`. */
  session.stop = async () => {
    const { name, body } = await session.next("stopped", "exited");
    if (name === "exited") return `exit ${body.exitCode}`;
    session.reason = body.reason;
    const [top] = await session.frames();
    return `${top.source.path?.slice(at("").length + 1) ?? top.source.name}:${top.line}`;
  };
  session.go = async (command) => { await session.send(command, { threadId: 1 }); return session.stop(); };
  session.locals = async (index = 0) => {
    const { scopes } = await session.send("scopes", { frameId: (await session.frames())[index].id });
    const all = {};
    for (const scope of scopes) for (const item of (await session.send("variables", { variablesReference: scope.variablesReference })).variables) all[item.name] ??= item;
    return all;
  };
  session.evaluate = async (expression, context = "watch") => session.send("evaluate", { expression, context, frameId: (await session.frames())[0]?.id });
  await session.send("initialize", { adapterID: "node" });
  session.launched = session.post("launch", { cwd: at(""), args, env });
  const first = await Promise.race([session.next("initialized", "exited"), session.launched.then((reply) => (reply.success ? new Promise(() => {}) : reply))]);
  if (first.success === false) { session.refused = first.message; return session; }
  if (first.name === "exited") { session.exit = first.body.exitCode; return session; }
  for (const [file, lines] of Object.entries(points)) await session.set(file, lines);
  await session.send("configurationDone");
  return session;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Listening TCP sockets of one process, as address:port. */
async function listening(pid) {
  const { readdir, readlink } = await import("node:fs/promises");
  const inodes = new Set();
  for (const fd of await readdir(`/proc/${pid}/fd`)) { const link = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => ""); const found = /^socket:\[(\d+)\]/.exec(link); if (found) inodes.add(found[1]); }
  const found = [];
  for (const table of ["tcp", "tcp6"]) for (const line of (await readFile(`/proc/${pid}/net/${table}`, "utf8")).split("\n").slice(1)) {
    const cells = line.trim().split(/\s+/);
    if (cells[3] === "0A" && inodes.has(cells[9])) found.push({ address: cells[1].split(":")[0], port: parseInt(cells[1].split(":")[1], 16) });
  }
  return found;
}
const reaches = (host, port) => new Promise((resolve) => { const socket = connect({ host, port, timeout: 1000 }, () => { socket.destroy(); resolve(true); }); socket.on("error", () => resolve(false)); socket.on("timeout", () => { socket.destroy(); resolve(false); }); });

const APP = `import { add } from "./add.ts";
interface Item { name: string; qty: number }
const items: Item[] = [{ name: "a", qty: 1 }, { name: "b", qty: 2 }];
let sum = 0;
for (const item of items) {
  sum = add(sum, item.qty);
}
console.log("sum", sum);
`;
const ADD = `export function add(a: number, b: number): number {
  const result = a + b;
  return result;
}
`;
const TS = { "package.json": `{ "type": "module" }`, "src/app.ts": APP, "src/add.ts": ADD };

test("TypeScript run directly: breakpoints in two files, stepping, stack, values and exit", options, async (t) => {
  const at = await project(t, TS);
  const d = await debug(t, at, ["src/app.ts"], { "src/app.ts": [6], "src/add.ts": [3] });
  assert.equal(await d.stop(), "src/app.ts:6");
  assert.equal(d.reason, "breakpoint");
  const { item, items, sum } = await d.locals();
  assert.equal(item.value, `{name: "a", qty: 1}`);
  assert.equal(items.value, `Array(2) [Object, Object]`);
  assert.equal(sum.value, "0");
  const { variables } = await d.send("variables", { variablesReference: item.variablesReference });
  assert.deepEqual(variables.map(({ name, value }) => [name, value]), [["name", `"a"`], ["qty", "1"]]);
  assert.equal((await d.evaluate("item.qty + 10")).result, "11");
  assert.equal(await d.go("stepIn"), "src/add.ts:2");
  assert.equal(d.reason, "step");
  assert.equal(await d.go("next"), "src/add.ts:3");
  assert.deepEqual((await d.frames()).slice(0, 2).map((frame) => [frame.name, frame.line]), [["add", 3], ["(anonymous)", 6]]);
  assert.equal(await d.go("stepOut"), "src/app.ts:5", "nothing was left to do on line 6");
  assert.equal(await d.go("continue"), "src/app.ts:6");
  await d.set("src/app.ts", []);
  assert.equal(await d.go("continue"), "src/add.ts:3", "the other file kept its breakpoint");
  await d.set("src/add.ts", []);
  assert.equal(await d.go("continue"), "exit 0");
  await d.next("terminated");
  assert.equal(d.output, "sum 3\nThe program exited with code 0.\n", "the program's output, without Node's debugger notices");
});

test("plain JavaScript, as a module and as CommonJS, stops from its first line", options, async (t) => {
  const at = await project(t, { "one.mjs": `const first = 1;\nimport("./two.cjs");\n`, "two.cjs": `const second = 2;\nmodule.exports = second;\n` });
  const d = await debug(t, at, ["one.mjs"], { "one.mjs": [1], "two.cjs": [1, 2] });
  assert.equal(await d.stop(), "one.mjs:1");
  assert.equal(await d.go("continue"), "two.cjs:1");
  assert.equal(await d.go("continue"), "two.cjs:2");
  assert.equal((await d.locals()).second.value, "2");
  assert.equal(await d.go("continue"), "exit 0");
});

test("a condition stops only when it is true, and one that is not valid says so", options, async (t) => {
  const at = await project(t, TS);
  const d = await debug(t, at, ["src/app.ts"], { "src/app.ts": [{ line: 6, condition: "item.name === 'b'" }, { line: 8, condition: "sum ==" }] });
  assert.equal(await d.stop(), "src/app.ts:6");
  assert.equal((await d.evaluate("item.name")).result, `"b"`);
  assert.equal(await d.go("continue"), "exit 0");
  assert.match(d.output, /app\.ts:8: the condition "sum ==" is not valid JavaScript, so this breakpoint never stops\. SyntaxError/);
});

/** Compiled by TypeScript 7.1.2 from src/ with --sourceMap: see the evidence folder. */
const compiled = async (kind) => {
  const folder = new URL("./fixtures/node-debug/", import.meta.url);
  const files = {};
  for (const name of ["src/main.ts", "src/util.ts", `${kind}/main.js`, `${kind}/main.js.map`, `${kind}/util.js`, `${kind}/util.js.map`]) files[name] = await readFile(new URL(name, folder), "utf8");
  return { ...files, "package.json": `{ "type": "${kind === "esm" ? "module" : "commonjs"}" }` };
};
for (const kind of ["cjs", "esm"]) {
  test(`compiled TypeScript (${kind}) with source maps shows and steps through the .ts files`, options, async (t) => {
    const at = await project(t, await compiled(kind));
    const d = await debug(t, at, [`${kind}/main.js`], { "src/main.ts": [3, 6], "src/util.ts": [3, 5] });
    assert.equal(await d.stop(), "src/util.ts:3", "code that runs as the module loads");
    assert.equal(await d.go("continue"), "src/main.ts:3");
    assert.equal(await d.go("next"), "src/main.ts:4");
    assert.equal(await d.go("continue"), "src/main.ts:6");
    assert.equal((await d.locals()).item.value, `{name: "a", qty: 1}`);
    assert.equal(await d.go("continue"), "src/util.ts:5");
    assert.equal(await d.go("next"), "src/util.ts:6");
    assert.deepEqual((await d.frames()).slice(0, 2).map((frame) => `${frame.name} ${frame.source.name}:${frame.line}`), ["twice util.ts:6", "(anonymous) main.ts:6"]);
    await d.set("src/util.ts", []);
    assert.equal(await d.go("stepOut"), "src/main.ts:5");
    await d.set("src/main.ts", [8]);
    assert.equal(await d.go("continue"), "src/main.ts:8", "a breakpoint added while paused");
    assert.equal(await d.go("continue"), "exit 0");
    assert.doesNotMatch(d.output, /never matched|Build again/);
  });
}

test("stepping over code that loads other files stops on the next line, not in them", options, async (t) => {
  const at = await project(t, { ...await compiled("cjs"),
    "start.js": `const before = 1;\nconst loaded = require("./cjs/main.js");\nconst after = 2;\nconsole.log(after);\n`,
    "wait.mjs": `const before = 1;\nconst loaded = await import("./cjs/util.js");\nconst after = 2;\nasync function inner() {\n  const two = await import("./start.js");\n  return two;\n}\nawait inner();\nconst end = 1;\n` });
  const d = await debug(t, at, ["start.js"], { "start.js": [1] });
  assert.equal(await d.stop(), "start.js:1");
  assert.equal(await d.go("next"), "start.js:2");
  assert.equal(await d.go("next"), "start.js:3");
  assert.equal(await d.go("next"), "start.js:4");
  assert.equal(await d.go("stepIn"), "exit 0", "Node's own code is not stepped into");
  const w = await debug(t, at, ["wait.mjs"], { "wait.mjs": [2, 5] });
  assert.equal(await w.stop(), "wait.mjs:2");
  assert.equal(await w.go("next"), "wait.mjs:3");
  assert.equal(await w.go("continue"), "wait.mjs:5");
  assert.equal(await w.go("next"), "wait.mjs:6");
  assert.equal(await w.go("continue"), "exit 0");
});

test("a breakpoint on the very first statement of compiled code stops there, with its condition", options, async (t) => {
  // One line, compiled as it is: "const a: number = 1;" then "const b = a;".
  const map = { version: 3, sources: ["../first.ts"], names: [], mappings: "AAAA,MAAM,CAAC,GAAW,CAAC,CAAC;AACpB,MAAM,CAAC,GAAG,CAAC,CAAC" };
  const files = { "first.ts": "const a: number = 1;\nconst b = a;\n", "out/first.mjs": "const a = 1;\nconst b = a;\n//# sourceMappingURL=first.mjs.map\n", "out/first.mjs.map": JSON.stringify(map) };
  const at = await project(t, files);
  const d = await debug(t, at, ["out/first.mjs"], { "first.ts": [1] });
  assert.equal(await d.stop(), "first.ts:1");
  assert.equal(await d.go("next"), "first.ts:2");
  const never = await debug(t, at, ["out/first.mjs"], { "first.ts": [{ line: 1, condition: "1 > 2" }] });
  assert.equal(await never.stop(), "exit 0");
});

test("source newer than the build, a map that is missing and a breakpoint that matches nothing are all said", options, async (t) => {
  const at = await project(t, await compiled("cjs"));
  const soon = new Date(Date.now() + 60_000);
  await utimes(at("src/util.ts"), soon, soon);
  await rm(at("cjs/main.js.map"));
  const d = await debug(t, at, ["cjs/main.js"], { "src/main.ts": [6] });
  assert.equal(await d.stop(), "exit 0");
  assert.match(d.output, /util\.ts changed after util\.js was built\. Build again/);
  assert.match(d.output, /main\.js: its source map could not be read, so stops show the JavaScript/);
  assert.match(d.output, /Breakpoints that never matched any running code: main\.ts:6\..*"sourceMap": true/);
});

test("--experimental-transform-types: lines Node moved are still right", options, async (t) => {
  const at = await project(t, { "app.ts": `enum Kind {\n  A,\n  B,\n}\n\nclass Box { constructor(public size: number) {} }\nconst box = new Box(Kind.B);\nconsole.log(box.size);\n` });
  const d = await debug(t, at, ["--experimental-transform-types", "app.ts"], { "app.ts": [8] });
  assert.equal(await d.stop(), "app.ts:8");
  assert.equal((await d.evaluate("box.size")).result, "1");
  assert.equal(await d.go("continue"), "exit 0");
});

test("a crash stops where it happened, then ends with Node's own report", options, async (t) => {
  const at = await project(t, { "app.cjs": `const settings = null;\nfunction read() {\n  return settings.name;\n}\nread();\n`,
    "io.mjs": `import { readFileSync } from "node:fs";\n\nreadFileSync("/no/such/file");\n`, "code.mjs": "process.exit(7);\n", "signal.mjs": `process.kill(process.pid, "SIGSEGV"); setTimeout(() => {}, 1000);\n` });
  const d = await debug(t, at, ["app.cjs"]);
  assert.equal(await d.stop(), "app.cjs:3");
  assert.equal(d.reason, "exception");
  assert.match(d.output, /Stopped on an uncaught error: TypeError: Cannot read properties of null/);
  assert.equal(await d.go("continue"), "exit 1");
  assert.match(d.output, /at read \(.*app\.cjs:3/);
  const io = await debug(t, at, ["io.mjs"]);
  const stopped = await io.stop();
  if (stopped !== "exit 1") { assert.equal(stopped, "io.mjs:3"); assert.equal(await io.go("continue"), "exit 1"); }
  assert.match(io.output, /ENOENT/);
  assert.equal(await (await debug(t, at, ["code.mjs"])).stop(), "exit 7");
  const signal = await debug(t, at, ["signal.mjs"]);
  assert.equal(await signal.stop(), "exit 139");
  assert.match(signal.output, /The program was ended by SIGSEGV/);
});

test("errors the program handles do not stop it", options, async (t) => {
  const at = await project(t, { "app.mjs": `try { null.x; } catch {}\nconst fail = async () => { throw new Error("handled"); };\ntry { await fail(); } catch {}\nawait fail().catch(() => {});\nawait Promise.allSettled([fail(), Promise.reject(1)]);\nconsole.log("fine");\n` });
  const d = await debug(t, at, ["app.mjs"]);
  assert.equal(await d.stop(), "exit 0", d.output);
  assert.match(d.output, /^fine\n/);
});

test("a program Node cannot start says why", options, async (t) => {
  const at = await project(t, { "bad.ts": "enum A { B }\n", "view.tsx": "export {};\n" });
  const bad = await debug(t, at, ["bad.ts"]);
  assert.equal(await bad.stop(), "exit 1");
  assert.match(bad.output, /enum is not supported in strip-only mode/);
  assert.match((await debug(t, at, ["view.tsx"])).refused, /Node cannot run \.tsx files\. To debug view\.tsx, compile it with source maps/);
  assert.match((await debug(t, at, ["--no-experimental-strip-types", "bad.ts"])).refused ?? "", /^$|too old/);
  assert.match((await debug(t, at, [])).refused, /names no program/);
  const option = await debug(t, at, ["--no-such-option", "bad.ts"]);
  assert.equal(option.exit, 9);
  assert.match(option.output, /bad option: --no-such-option/);
});

const SERVER = `let ticks = 0;\nsetInterval(() => {\n  ticks += 1;\n}, 20);\nconsole.log("up");\n`;

test("Pause, then Stop ends the program and closes its port", options, async (t) => {
  const at = await project(t, { "app.mjs": SERVER });
  const d = await debug(t, at, ["app.mjs"]);
  await sleep(200);
  await d.send("pause", { threadId: 1 });
  assert.match(await d.stop(), /^app\.mjs:[34]$/);
  assert.equal(d.reason, "pause");
  await d.send("continue");
  const [socket, ...others] = await listening(d.pid);
  assert.equal(others.length, 0, "one port");
  assert.equal(socket.address, "0100007F", "on this machine only");
  assert.equal(await reaches("127.0.0.1", socket.port), true);
  const outside = Object.values(networkInterfaces()).flat().filter((item) => !item.internal && item.family === "IPv4");
  for (const { address } of outside) assert.equal(await reaches(address, socket.port), false, address);
  const listing = await fetch(`http://127.0.0.1:${socket.port}/json/list`).then((reply) => reply.text());
  assert.doesNotMatch(listing, /ws:|[0-9a-f]{8}-/, "the port does not give out its address");
  await d.send("disconnect", { terminateDebuggee: true });
  assert.equal(alive(d.pid), false);
  assert.equal(await reaches("127.0.0.1", socket.port), false);
  const again = await debug(t, at, ["app.mjs"], { "app.mjs": [3] });
  assert.equal(await again.stop(), "app.mjs:3", "started again");
});

test("Stop while paused runs no more of the program, even if it handles SIGTERM", options, async (t) => {
  const at = await project(t, { "app.mjs": `import { writeFileSync } from "node:fs";\nprocess.on("SIGTERM", () => {});\nconst here = 1;\nwriteFileSync("ran-on", "x");\n` });
  const d = await debug(t, at, ["app.mjs"], { "app.mjs": [3] });
  assert.equal(await d.stop(), "app.mjs:3");
  await d.send("disconnect", { terminateDebuggee: true });
  assert.equal(alive(d.pid), false);
  await assert.rejects(readFile(at("ran-on")));
});

test("the program ends when the adapter's input closes, as when the IDE is gone", options, async (t) => {
  const at = await project(t, { "app.mjs": SERVER });
  const d = await debug(t, at, ["app.mjs"]);
  d.adapter.stdin.end();
  await new Promise((resolve) => d.adapter.once("exit", resolve));
  assert.equal(alive(d.pid), false);
});

test("two sessions at once: stopping one leaves the other debugging", options, async (t) => {
  const at = await project(t, { "app.mjs": SERVER });
  const [one, two] = await Promise.all([debug(t, at, ["app.mjs"], { "app.mjs": [3] }), debug(t, at, ["app.mjs"], { "app.mjs": [3] })]);
  assert.equal(await one.stop(), "app.mjs:3");
  assert.equal(await two.stop(), "app.mjs:3");
  assert.notEqual((await listening(one.pid))[0].port, (await listening(two.pid))[0].port);
  await one.send("disconnect", { terminateDebuggee: true });
  assert.equal(await two.go("continue"), "app.mjs:3");
  assert.equal((await two.evaluate("ticks")).result, "1");
  assert.equal(alive(two.pid), true);
});

test("child processes and workers run instead of waiting for a debugger", options, async (t) => {
  const at = await project(t, { "app.mjs": `import { fork } from "node:child_process";
import { Worker, isMainThread } from "node:worker_threads";
import { fileURLToPath } from "node:url";
const self = fileURLToPath(import.meta.url);
const ended = (child) => new Promise((done) => child.on("exit", done));
if (!isMainThread) await ended(fork(self, ["child"]));
else if (process.argv[2] !== "child") { await ended(fork(self, ["child"])); await ended(new Worker(self)); console.log("all ran", process.execArgv.length); }
` });
  const d = await debug(t, at, ["app.mjs"]);
  assert.equal(await d.stop(), "exit 0");
  assert.match(d.output, /all ran 0/);
});

test("options that would open the port or start a second program are left out, and the program's own are not", options, async (t) => {
  const at = await project(t, { "app.mjs": `console.log(process.argv.slice(2).join(" "), "|", process.env.NODE_OPTIONS, process.env.MODE);\nsetTimeout(() => {}, 300);\n`, "e.env": "NODE_OPTIONS=--inspect=0.0.0.0:0\n" });
  const d = await debug(t, at, ["--inspect=0.0.0.0:0", "--watch", "--watch-path", "src", "app.mjs", "--watch", "--inspect"], {},
    { env: { NODE_OPTIONS: "--inspect=0.0.0.0:0 --no-warnings", MODE: "test" } });
  await sleep(150);
  assert.deepEqual((await listening(d.pid)).map((item) => item.address), ["0100007F"]);
  assert.equal(await d.stop(), "exit 0");
  assert.match(d.output, /^Left out while debugging: --inspect=0\.0\.0\.0:0 --watch --watch-path src\n--watch --inspect \| --no-warnings test\n/);
});

test("a debugger option with a separate value goes with its value, and an over-long expression says so", options, async (t) => {
  const at = await project(t, { "app.mjs": `const one = 1;\nconsole.log(process.env.NODE_OPTIONS);\n` });
  const d = await debug(t, at, ["--inspect_port", "0.0.0.0:0", "app.mjs"], { "app.mjs": [{ line: 1, condition: `one === "${"x".repeat(70_000)}"` }, 2] },
    { env: { NODE_OPTIONS: "--inspect-port 0.0.0.0:9229 --no-warnings --debug-port 1" } });
  assert.equal(await d.stop(), "app.mjs:2", "the other breakpoint still works");
  assert.match(d.output, /app\.mjs:1: this breakpoint's condition can't be used: it is too long to send to the program \(over 60,000 characters\)/);
  await assert.rejects(d.evaluate(`"${"x".repeat(70_000)}"`), /too long to send/);
  assert.equal(await d.go("continue"), "exit 0");
  assert.match(d.output, /\n--no-warnings\n/);
});

test("large values stay small on the way to the IDE", options, async (t) => {
  const at = await project(t, { "app.mjs": `const list = Array.from({ length: 200000 }, (_, i) => i);\nconst text = "x".repeat(9_000_000);\nconst map = new Map([["k", { deep: true }]]);\nclass Point { x = 1; get y() { return 2; } }\nconst point = new Point();\nconst nothing = null, missing = undefined, big = 10n, when = new Date(0);\nconsole.log(1);\n` });
  const d = await debug(t, at, ["app.mjs"], { "app.mjs": [7] });
  await d.stop();
  const all = await d.locals();
  assert.ok(all.text.value.length < 1100);
  const { variables } = await d.send("variables", { variablesReference: all.list.variablesReference });
  assert.equal(variables.length, 1001);
  assert.deepEqual([variables[999].value, variables.at(-1).value], ["999", "199000 more not shown"]);
  assert.equal(all.map.value, `Map(1) {"k" => Object}`);
  assert.deepEqual([all.point.value, all.nothing.value, all.missing.value, all.big.value], ["Point {x: 1}", "null", "undefined", "10n"]);
  assert.match(all.when.value, /1970/);
  assert.equal((await d.evaluate("text")).result.length < 1100, true);
});

test("hovering never runs code that changes the program; Watch may; old frames are refused", options, async (t) => {
  const at = await project(t, { "app.mjs": `let count = 0;\nconst bump = () => ++count;\nconst a = 1;\nconst b = 2;\n` });
  const d = await debug(t, at, ["app.mjs"], { "app.mjs": [3] });
  await d.stop();
  await assert.rejects(d.evaluate("bump()", "hover"), /side-effect/);
  assert.equal((await d.evaluate("count", "hover")).result, "0");
  assert.equal((await d.evaluate("bump()")).result, "1");
  await assert.rejects(d.evaluate("nope.x"), /ReferenceError: nope is not defined/);
  const [{ id }] = await d.frames();
  await d.go("next");
  await assert.rejects(d.send("evaluate", { expression: "1", frameId: id }), /moved on/);
});

test("a project opened through a link keeps the path Craidd uses", options, async (t) => {
  const at = await project(t, { "real/app.mjs": "const a = 1;\nconst b = 2;\n" });
  await symlink(at("real"), at("link"));
  const d = await debug(t, at, ["link/app.mjs"], { "link/app.mjs": [2] });
  assert.equal(await d.stop(), "link/app.mjs:2");
});

test("stepping follows await, recursion, a returned function and a debugger statement", options, async (t) => {
  const at = await project(t, { "app.mjs": `const wait = (ms) => new Promise((done) => setTimeout(done, ms, ms));
async function work(n) {
  const one = await wait(n);
  const two = await wait(one + 1);
  return two;
}
const first = await work(1);
function down(n) {
  if (n === 0) return 0;
  const below = down(n - 1);
  return below + 1;
}
const depth = down(3);
debugger;
const list = [1, 2].map((n) => n + depth);
console.log(first, list.length);
` });
  const d = await debug(t, at, ["app.mjs"], { "app.mjs": [3, 10] });
  assert.equal(await d.stop(), "app.mjs:3");
  assert.equal(await d.go("next"), "app.mjs:4");
  assert.equal(await d.go("next"), "app.mjs:5");
  assert.equal(await d.go("continue"), "app.mjs:10");
  await d.set("app.mjs", []);
  assert.equal(await d.go("next"), "app.mjs:11");
  assert.equal((await d.evaluate("n")).result, "3", "the same call, not a deeper one");
  assert.equal(await d.go("stepOut"), "app.mjs:14");
  assert.equal(await d.go("next"), "app.mjs:15");
  assert.equal(await d.go("next"), "app.mjs:16");
  assert.equal(await d.go("continue"), "exit 0");
});

test("an error in a timer stops in a module too, and a breakpoint can be added while it runs", options, async (t) => {
  const at = await project(t, { "app.mjs": `let n = 0;\nsetInterval(() => {\n  n += 1;\n  if (n > 50) {\n    throw new Error("late");\n  }\n}, 10);\n` });
  const d = await debug(t, at, ["app.mjs"]);
  await sleep(100);
  await d.set("app.mjs", [3]);
  assert.equal(await d.stop(), "app.mjs:3");
  await d.set("app.mjs", []);
  assert.equal(await d.go("continue"), "app.mjs:5");
  assert.equal(d.reason, "exception");
  assert.equal(await d.go("continue"), "exit 1");
});

test("a program of 400 files starts without a long wait", options, async (t) => {
  const files = {};
  for (let i = 0; i < 400; i++) files[`lib/m${i}.cjs`] = `exports.n = ${i};\n`;
  const at = await project(t, { ...files, "app.cjs": `let sum = 0;\nfor (let i = 0; i < 400; i++) sum += require("./lib/m" + i + ".cjs").n;\nconsole.log(sum);\n` });
  const began = Date.now();
  const d = await debug(t, at, ["app.cjs"], { "app.cjs": [3] });
  assert.equal(await d.stop(), "app.cjs:3");
  t.diagnostic(`${Date.now() - began} ms`);
  assert.ok(Date.now() - began < 5000);
});
