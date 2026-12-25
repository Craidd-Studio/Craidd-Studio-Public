// The Tauri debug adapter between a stand-in lldb-dap and a stand-in WebKit inspector. The real pair needs a
// desktop and a built app: tests/ui/debug-tauri.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ADAPTER = fileURLToPath(new URL("../src-tauri/src/commands/tauri_debug_adapter.mjs", import.meta.url));
const options = { timeout: 30_000 };

/** Plays lldb-dap and, on the port it is told, WebKit's inspector with one page, or two. Commands arrive as `x-` requests. */
const STAND_IN = `#!/usr/bin/env node
const { createServer } = require("node:http"); const { createHash } = require("node:crypto");
const send = (m) => { const b = Buffer.from(JSON.stringify({ seq: 0, ...m })); process.stdout.write("Content-Length: " + b.length + "\\r\\n\\r\\n"); process.stdout.write(b); };
const seen = []; let target = "page-1", page = null, running = false, late = null; const placed = new Set(); const clients = new Map();
const text = (value, n = 1) => { const b = Buffer.from(JSON.stringify(value)); const head = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]); clients.get(n)?.write(Buffer.concat([head, b])); };
const tell = (method, params, n) => text({ method: "Target.dispatchMessageFromTarget", params: { targetId: target, message: JSON.stringify({ method, params }) } }, n);
function inspect(port) {
  const server = createServer((_, reply) => reply.end(page ? "<a href='/socket/1/1/WebPage'>" + (page === "two" ? "<a href='/socket/1/2/WebPage'>" : "") : "nothing"));
  server.on("upgrade", (request, socket) => {
    const n = Number(request.url.split("/")[3]); clients.get(n)?.destroy(); clients.set(n, socket); socket.on("error", () => {});
    socket.write("HTTP/1.1 101 x\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\\r\\n\\r\\n");
    if (page !== "mute") text({ method: "Target.targetCreated", params: { targetInfo: { targetId: "page-1", type: "page", isProvisional: false } } }, n);
    let held = Buffer.alloc(0);
    socket.on("data", (data) => {
      held = Buffer.concat([held, data]);
      for (;;) {
        if (held.length < 6) return;
        let size = held[1] & 127, at = 2; if (size === 126) { size = held.readUInt16BE(2); at = 4; }
        if (held.length < at + 4 + size) return;
        const mask = held.subarray(at, at + 4), body = Buffer.from(held.subarray(at + 4, at + 4 + size)).map((byte, i) => byte ^ mask[i % 4]);
        const code = held[0] & 15; held = held.subarray(at + 4 + size);
        if (code !== 1 || socket !== clients.get(n)) continue;
        const { id, method, params } = JSON.parse(JSON.parse(body).params.message); seen.push({ method, params });
        const result = method === "Debugger.evaluateOnCallFrame" ? { result: { type: "number", value: 42, description: "42" }, wasThrown: false } : method === "Runtime.evaluate" ? { result: { type: "string", value: "settings" }, wasThrown: false }  : {};
        // As WebKit does: a breakpoint is known by its place, and one place holds one.
        const place = n + ":" + params?.urlRegex + ":" + params?.lineNumber; let error;
        if (method === "Debugger.setBreakpointByUrl") { if (placed.has(place)) error = { message: "Breakpoint for given location already exists." }; else { placed.add(place); result.breakpointId = place; } }
        if (method === "Debugger.removeBreakpoint") placed.delete(params.breakpointId);
        const answer = () => text({ method: "Target.dispatchMessageFromTarget", params: { targetId: target, message: JSON.stringify(error ? { id, error } : { id, result }) } }, n);
        if (late && method === "Debugger.setBreakpointByUrl") late.push(answer); else answer();
      }
    });
  });
  server.listen(port, "127.0.0.1");
}
let input = Buffer.alloc(0);
process.stdin.on("end", () => process.exit(0)).on("data", (data) => {
  input = Buffer.concat([input, data]);
  for (;;) {
    const end = input.indexOf("\\r\\n\\r\\n"); if (end < 0) return;
    const size = Number(/(\\d+)/.exec(input.subarray(0, end))[1]); if (input.length < end + 4 + size) return;
    const { seq, command, arguments: args } = JSON.parse(input.subarray(end + 4, end + 4 + size)); input = input.subarray(end + 4 + size);
    const reply = (body, success = true, message) => send({ type: "response", request_seq: seq, command, success, message, body });
    if (command === "launch") { reply({ args, options: process.env.NODE_OPTIONS ?? null, leaked: Object.keys(process.env).filter((k) => /^CRAIDD_(NODE|LLDB)/.test(k)) }); running = true; const at = args.env?.find((entry) => entry.startsWith("WEBKIT_INSPECTOR_HTTP_SERVER=")); if (at) inspect(Number(at.split(":")[1])); send({ type: "event", event: "process", body: {} }); }
    else if (command === "x-page") { page = args.open; reply(); }
    else if (command === "x-tell") { tell(args.method, args.params, args.page ?? 1); reply(); }
    else if (command === "x-drop") { clients.get(args.page ?? 1).destroy(); reply(); }
    else if (command === "x-seen") reply({ seen, placed: [...placed] });
    else if (command === "x-replace") { late = null; placed.clear(); target = "page-" + args.to; text({ method: "Target.didCommitProvisionalTarget", params: { oldTargetId: "page-0", newTargetId: "page-" + args.to } }); reply(); }
    else if (command === "x-late") { if (args.on) late = []; else { const held = late; late = null; for (const answer of held) answer(); } reply(); }
    else if (command === "x-stop") { running = false; reply(); send({ type: "event", event: "stopped", body: { threadId: 7, reason: "breakpoint", allThreadsStopped: true } }); }
    else if (command === "threads") running ? reply(undefined, false, "notStopped") : reply({ threads: [{ id: 7, name: "app" }] });
    else if (command === "continue") { running = true; reply({ allThreadsContinued: true }); }
    else { reply({ echoed: args }); if (command === "disconnect") process.exit(0); }
  }
});
`;

async function session(t, { window = true, open = window } = {}) {
  const root = await mkdtemp(join(tmpdir(), "tauri-adapter-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/main.ts"), "one();\ntwo();\nthree();\n");
  await writeFile(join(root, "lldb-dap"), STAND_IN);
  await chmod(join(root, "lldb-dap"), 0o755);
  // As Vite does, with code that is the source line for line, and so needs no map.
  const vite = createServer((_, reply) => { reply.setHeader("content-type", "text/javascript"); reply.end("one();\ntwo();\nthree();\n"); });
  await new Promise((resolve) => vite.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${vite.address().port}`;
  const child = spawn(process.execPath, [ADAPTER], { env: { ...process.env, CRAIDD_LLDB_DAP: join(root, "lldb-dap"), CRAIDD_NODE_OPTIONS: "--no-warnings" }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(async () => { child.kill("SIGKILL"); vite.closeAllConnections(); vite.close(); await rm(root, { recursive: true, force: true }); });
  const waiting = new Map();
  const events = [];
  let watch = () => {};
  let held = Buffer.alloc(0);
  let seq = 0;
  child.stdout.on("data", (data) => {
    held = Buffer.concat([held, data]);
    for (;;) {
      const end = held.indexOf("\r\n\r\n");
      if (end < 0) return;
      const size = Number(/(\d+)/.exec(held.subarray(0, end))[1]);
      if (held.length < end + 4 + size) return;
      const message = JSON.parse(held.subarray(end + 4, end + 4 + size));
      held = held.subarray(end + 4 + size);
      if (message.type === "response") waiting.get(message.request_seq)(message);
      else { events.push(message); watch(); }
    }
  });
  const d = {
    child, file: join(root, "src/main.ts"), url,
    raw: (command, args = {}) => new Promise((resolve) => {
      waiting.set(++seq, resolve);
      const body = Buffer.from(JSON.stringify({ seq, type: "request", command, arguments: args }));
      child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      child.stdin.write(body);
    }),
    async ask(command, args) { const { success, message, body } = await d.raw(command, args); if (!success) throw new Error(message); return body; },
    next: (name, test = () => true) => new Promise((resolve) => {
      watch = () => { const at = events.findIndex(({ event, body }) => event === name && test(body)); if (at >= 0) { watch = () => {}; resolve(events.splice(at, 1)[0].body); } };
      watch();
    }),
    said: (pattern) => d.next("output", ({ output }) => pattern.test(output)),
    async pauseWindow(page = 1) {
      await d.ask("x-tell", { page, method: "Debugger.paused", params: { reason: "Breakpoint", callFrames: [{ callFrameId: "f", functionName: "go", location: { scriptId: "1", lineNumber: 0, columnNumber: 0 }, scopeChain: [], this: { type: "undefined" } }] } });
    },
  };
  d.launched = await d.ask("launch", { program: "app", env: ["MINE=1", ...(window ? ["WEBKIT_INSPECTOR_HTTP_SERVER=0.0.0.0:1"] : [])], ...(window ? { craiddWindow: { root, url } } : {}) });
  if (open) {
    await d.ask("x-page", { open });
    await d.said(/only this computer can reach/);
    const pages = open === "two" ? [1, 2] : [1];
    while ((await d.ask("threads")).threads.length < pages.length) await new Promise((resolve) => setTimeout(resolve, 20));
    for (const page of pages) await d.ask("x-tell", { page, method: "Debugger.scriptParsed", params: { scriptId: "1", url: `${url}/src/main.ts` } });
  }
  return d;
}

test("lldb-dap gets the launch as Craidd sent it, plus a loopback inspector address for this run", options, async (t) => {
  const { launched } = await session(t);
  assert.deepEqual(Object.keys(launched.args).sort(), ["env", "program"]);
  assert.equal(launched.args.env.length, 2, "one inspector address, and never the project's own");
  assert.equal(launched.args.env[0], "MINE=1");
  assert.match(launched.args.env[1], /^WEBKIT_INSPECTOR_HTTP_SERVER=127\.0\.0\.1:\d+$/);
  assert.equal(launched.options, "--no-warnings", "the user's own NODE_OPTIONS");
  assert.deepEqual(launched.leaked, []);
});

test("without a window everything passes through and no inspector is asked for", options, async (t) => {
  const d = await session(t, { window: false });
  assert.deepEqual(d.launched.args, { program: "app", env: ["MINE=1"] });
  const args = { source: { path: "/a/lib.rs" }, breakpoints: [{ line: 3 }] };
  assert.deepEqual(await d.ask("setBreakpoints", args), { echoed: args });
  assert.deepEqual(await d.raw("threads").then(({ success, message }) => ({ success, message })), { success: false, message: "notStopped" });
});

test("Rust and the window stop in turn, and each stop comes back while the other goes on", options, async (t) => {
  const d = await session(t);
  await d.pauseWindow();
  const { threadId, allThreadsStopped } = await d.next("stopped");
  assert.equal(allThreadsStopped, false);
  assert.deepEqual((await d.ask("threads")).threads.map(({ id }) => id), [threadId], "listed though Rust runs");
  const { stackFrames: [frame] } = await d.ask("stackTrace", { threadId });
  assert.equal(frame.source.path, d.file);
  assert.equal(frame.line, 1);
  assert.equal((await d.ask("evaluate", { expression: "x", frameId: frame.id })).result, "42");
  await assert.rejects(d.ask("evaluate", { expression: "x = 1", frameId: frame.id, context: "hover" }), /names and their members only/);

  await d.ask("x-stop");
  assert.equal((await d.next("stopped")).threadId, 7);
  await assert.rejects(d.ask("evaluate", { expression: "x", frameId: frame.id }), /Rust is paused/);
  await d.ask("continue", { threadId: 7 });
  assert.equal((await d.next("stopped")).threadId, threadId, "the window is still paused");

  await d.ask("x-stop");
  await d.next("stopped");
  await d.ask("continue", { threadId });
  assert.equal((await d.next("stopped")).threadId, 7, "Rust is still paused");
});

test("a paused window that reloads is reported as running", options, async (t) => {
  const d = await session(t);
  await d.pauseWindow();
  const { threadId } = await d.next("stopped");
  await d.ask("x-tell", { method: "Debugger.globalObjectCleared", params: {} });
  assert.deepEqual(await d.next("continued"), { threadId, allThreadsContinued: false });
  await assert.rejects(d.ask("stackTrace", { threadId }), /running/);
});

for (const [how, leave] of [
  ["reloads", (d) => d.ask("x-tell", { page: 1, method: "Debugger.globalObjectCleared", params: {} })],
  ["closes", (d) => d.ask("x-drop", { page: 1 })],
  ["continues", (d, threadId) => d.ask("continue", { threadId })],
]) {
  test(`the window that stopped first ${how}: the one still paused is shown again`, options, async (t) => {
    const d = await session(t, { open: "two" });
    await d.pauseWindow(1);
    const { threadId: first } = await d.next("stopped");
    await d.pauseWindow(2);
    const { threadId: last } = await d.next("stopped");
    assert.notEqual(first, last);
    await leave(d, first);
    assert.equal((await d.next("continued")).threadId, first);
    assert.deepEqual(await d.next("stopped"), { reason: "breakpoint", threadId: last, allThreadsStopped: false });
  });
}

test("Continue on a running window says that Rust is what is paused", options, async (t) => {
  const d = await session(t);
  await d.pauseWindow();
  const { threadId } = await d.next("stopped");
  await d.ask("continue", { threadId });
  await assert.rejects(d.ask("continue", { threadId }), /this window is running/);
  await d.ask("x-stop");
  await d.next("stopped");
  await d.ask("threads"); // As Craidd does at each stop.
  await assert.rejects(d.ask("continue", { threadId }), /this window is not paused, Rust is: choose "app #7" in Threads/i);
});

test("a window is named after itself", options, async (t) => {
  const d = await session(t);
  await d.pauseWindow();
  await d.next("stopped");
  let names = [];
  for (let tries = 0; tries < 50 && !names.includes("Tauri window: settings"); tries += 1) { await new Promise((resolve) => setTimeout(resolve, 20)); names = (await d.ask("threads")).threads.map(({ name }) => name); }
  assert.deepEqual(names, ["Tauri window: settings"]);
});

test("a breakpoint covers every version of the file Vite may serve", options, async (t) => {
  const d = await session(t);
  const { breakpoints } = await d.ask("setBreakpoints", { source: { path: d.file }, breakpoints: [{ line: 2, condition: "n > 1" }] });
  assert.equal(breakpoints[0].verified, true);
  let point;
  for (; !point; await new Promise((resolve) => setTimeout(resolve, 20))) point = (await d.ask("x-seen")).seen.find(({ method }) => method === "Debugger.setBreakpointByUrl")?.params;
  assert.equal(point.lineNumber, 1);
  assert.equal(point.options.condition, "n > 1");
  assert.match(`${d.url}/src/main.ts?t=123`, new RegExp(point.urlRegex));
  assert.doesNotMatch(`${d.url}/src/mainXts`, new RegExp(point.urlRegex));
});

/** The page's own list of breakpoints, once it is as expected or has had time to be. */
async function placed(d, count) {
  let found;
  for (let tries = 0; tries < 50; tries += 1) { found = (await d.ask("x-seen")).placed; if (found.length === count) break; await new Promise((resolve) => setTimeout(resolve, 20)); }
  await new Promise((resolve) => setTimeout(resolve, 100));
  return (await d.ask("x-seen")).placed.map((place) => Number(place.split(":").at(-1)) + 1);
}
const asked = async (d, times) => { while ((await d.ask("x-seen")).seen.filter(({ method }) => method === "Debugger.setBreakpointByUrl").length < times) await new Promise((resolve) => setTimeout(resolve, 20)); };

for (const [what, begin] of [
  ["a window that is opening", async (d, breakpoints) => {
    await d.ask("setBreakpoints", breakpoints);
    await d.ask("x-late", { on: true });
    await d.ask("x-page", { open: true });
    await asked(d, 1);
  }],
  ["a new version of the file", async (d, breakpoints) => {
    await d.ask("x-page", { open: true });
    await d.said(/only this computer can reach/);
    await d.ask("setBreakpoints", breakpoints);
    assert.deepEqual(await placed(d, 1), [2]);
    await d.ask("x-late", { on: true });
    // One line longer at the top, so the breakpoint has to move.
    const map = Buffer.from(JSON.stringify({ version: 3, sources: ["main.ts"], names: [], mappings: ";AAAA;AACA;AACA" })).toString("base64");
    await d.ask("x-tell", { method: "Debugger.scriptParsed", params: { scriptId: "2", url: `${d.url}/src/main.ts?t=2`, sourceMapURL: `data:application/json;base64,${map}` } });
    await asked(d, 2);
  }],
]) {
  test(`${what} answers late: a breakpoint removed meanwhile does not stay`, options, async (t) => {
    const d = await session(t, { open: false });
    await begin(d, { source: { path: d.file }, breakpoints: [{ line: 2 }] });
    await d.ask("setBreakpoints", { source: { path: d.file }, breakpoints: [] });
    await d.ask("x-late", { on: false });
    assert.deepEqual(await placed(d, 0), []);
  });

  test(`${what} answers late: a breakpoint set again meanwhile is kept, and can be removed`, options, async (t) => {
    const d = await session(t, { open: false });
    await begin(d, { source: { path: d.file }, breakpoints: [{ line: 2 }] });
    await d.ask("setBreakpoints", { source: { path: d.file }, breakpoints: [{ line: 2, condition: "n > 1" }] });
    await d.ask("x-late", { on: false });
    assert.equal((await placed(d, 1)).length, 1);
    assert.equal((await d.ask("x-seen")).seen.findLast(({ method }) => method === "Debugger.setBreakpointByUrl").params.options.condition, "n > 1");
    await d.ask("setBreakpoints", { source: { path: d.file }, breakpoints: [] });
    assert.deepEqual(await placed(d, 0), []);
  });
}

for (const when of ["once open", "while it opens"]) {
  test(`a page replaced ${when}, before it answers, holds up neither breakpoints nor Continue`, options, async (t) => {
    const d = await session(t, { open: false });
    const at = (line) => ({ source: { path: d.file }, breakpoints: [{ line }] });
    if (when === "while it opens") await d.ask("setBreakpoints", at(2));
    else { await d.ask("x-page", { open: true }); await d.said(/only this computer can reach/); }
    await d.ask("x-late", { on: true });
    if (when === "while it opens") await d.ask("x-page", { open: true });
    else await d.ask("setBreakpoints", at(2));
    await asked(d, 1);
    await d.ask("x-replace", { to: 2 }); // The old page's answer never comes.
    assert.deepEqual(await placed(d, 1), [2]);
    await d.ask("setBreakpoints", at(3));
    assert.deepEqual(await placed(d, 1), [3]);
    await d.ask("x-tell", { method: "Debugger.scriptParsed", params: { scriptId: "1", url: `${d.url}/src/main.ts` } });
    await d.pauseWindow();
    const { threadId } = await d.next("stopped");
    await d.ask("continue", { threadId });
  });
}

test("a debugger that takes the window's connection is reported, and Rust goes on", options, async (t) => {
  const d = await session(t);
  await d.ask("x-drop");
  await d.said(/Another program on this computer connected to the window's debugger/);
  await d.ask("x-stop");
  assert.equal((await d.next("stopped")).threadId, 7);
});

test("a window that offers no debugger is explained, and one that appears later is still debugged", { ...options, timeout: 60_000 }, async (t) => {
  const d = await session(t, { open: false });
  await d.said(/did not offer a debugger, so breakpoints in its TypeScript won't stop[\s\S]*Rust debugging continues/);
  await d.ask("x-page", { open: true });
  await d.said(/only this computer can reach/);
});

test("an inspector that never answers is given up on, and Rust goes on", { ...options, timeout: 60_000 }, async (t) => {
  const d = await session(t, { open: false });
  await d.ask("x-page", { open: "mute" });
  await d.said(/its debugger did not answer[\s\S]*Rust debugging continues/);
  await d.ask("x-stop");
  assert.equal((await d.next("stopped")).threadId, 7);
});

test("the adapter ends with lldb-dap, and with Craidd", options, async (t) => {
  const first = await session(t);
  const ended = new Promise((resolve) => first.child.once("exit", resolve));
  await first.raw("disconnect");
  assert.equal(await ended, 0);
  const second = await session(t);
  const closed = new Promise((resolve) => second.child.once("exit", resolve));
  second.child.stdin.end();
  assert.equal(await closed, 0);
});
