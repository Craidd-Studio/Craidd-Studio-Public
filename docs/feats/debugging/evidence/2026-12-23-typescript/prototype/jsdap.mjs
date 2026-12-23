// Scratch prototype: one DAP adapter over stdio for Node (CDP) and WebKitGTK/Tauri (WebKit inspector protocol).
import { spawn } from "node:child_process"; import { SourceMap } from "node:module"; import { createServer } from "node:net";
import { readFile, realpath } from "node:fs/promises"; import { fileURLToPath } from "node:url"; import path from "node:path";
let seq = 0; const emit = o => { const b = Buffer.from(JSON.stringify({ seq: ++seq, ...o })); process.stdout.write(`Content-Length: ${b.length}\r\n\r\n`); process.stdout.write(b); };
const event = (event, body = {}) => emit({ type: "event", event, body }), log = s => event("output", { category: "console", output: s + "\n" });
let cfg, child, ws, webkit = false, target, rpcId = 0, outerId = 0, ended = false, reloaded = false; const waits = new Map(), scripts = new Map(), wanted = new Map(), ids = new Map(); let bpId = 0, frames = [], refs = [], stepping = null, onPaused;
let targetReady; const haveTarget = new Promise(r => targetReady = r);
function rpc(method, params = {}) { return new Promise((ok, no) => { const id = ++rpcId; waits.set(id, m => m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result)); const text = JSON.stringify({ id, method, params });
  ws.send(webkit ? JSON.stringify({ id: ++outerId, method: "Target.sendMessageToTarget", params: { targetId: target, message: text } }) : text); }); }
async function connect(url) { ws = new WebSocket(url);
  ws.onmessage = async e => { const m = JSON.parse(typeof e.data === "string" ? e.data : await e.data.text());
    if (!webkit) return incoming(m);
    if (m.method === "Target.targetCreated" && m.params.targetInfo.type === "page" && !m.params.targetInfo.isProvisional) { target = m.params.targetInfo.targetId; targetReady(); }
    else if (m.method === "Target.dispatchMessageFromTarget") incoming(JSON.parse(m.params.message)); };
  ws.onclose = () => { if (webkit && !child) finish(); }; await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("inspector connection failed")); }); if (webkit) await haveTarget; }
function incoming(m) { if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); } else if (m.method === "Debugger.scriptParsed") parsed(m.params); else if (m.method === "Debugger.globalObjectCleared") scripts.clear(); else if (m.method === "Debugger.paused") pausedAt(m.params);
  else if (m.method === "Debugger.resumed") { frames = []; refs = []; } else if (m.method === "Runtime.executionContextDestroyed" && !webkit) { ws.close(); } }
// Script URL -> local path. Vite serves the project root, so its URL path is the file path.
const localOf = url => url.startsWith("file://") ? fileURLToPath(url) : cfg.devUrl && url.startsWith(cfg.devUrl) ? path.join(cfg.webRoot, decodeURIComponent(new URL(url).pathname)) : null;
async function parsed(s) { const script = { url: s.url, file: s.url && localOf(s.url), id: s.scriptId }; scripts.set(s.scriptId, script);
  script.ready = (async () => { const u = s.sourceMapURL; if (!u || !script.file) return;
    try { const text = u.startsWith("data:") ? Buffer.from(u.slice(u.indexOf(",") + 1), "base64").toString() : s.url.startsWith("file:") ? await readFile(path.resolve(path.dirname(script.file), u), "utf8") : await (await fetch(new URL(u, s.url))).text();
      const raw = JSON.parse(text); script.map = new SourceMap(raw); script.sources = new Map(raw.sources.map(x => [x.startsWith("file:") ? fileURLToPath(x) : path.resolve(path.dirname(script.file), raw.sourceRoot ?? "", x), x])); script.mappings = decode(raw); } catch (e) { log(`source map for ${s.url}: ${e.message}`); } })();
  await script.ready; for (const file of wanted.keys()) await bind(file, script); }
// Vite's URL for a file is known, so its breakpoints can be set before the page first runs it.
async function prefetch(file) { const url = new URL(path.relative(cfg.webRoot, file), cfg.devUrl + "/").href; try { const u = (await (await fetch(url)).text()).match(/sourceMappingURL=(\S+)\s*$/)?.[1]; await parsed({ scriptId: "pre:" + url, url, sourceMapURL: u }); } catch (e) { log(e.message); } }
function decode(raw) { const out = [], A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"; let src = 0, sl = 0, sc = 0;
  raw.mappings.split(";").forEach((row, gl) => { let gc = 0; if (!row) return; for (const seg of row.split(",")) { const v = []; let n = 0, sh = 0; for (const ch of seg) { const d = A.indexOf(ch); n |= (d & 31) << sh; if (d & 32) sh += 5; else { v.push(n & 1 ? -(n >> 1) : n >> 1); n = sh = 0; } } gc += v[0]; if (v.length > 3) { src += v[1]; sl += v[2]; sc += v[3]; out.push([gl, gc, raw.sources[src], sl, sc]); } } }); return out; }
function generated(script, file, line) { // 1-based original line -> generated {line, column}, moving down to the next line with code
  if (!script.map) return script.file === file ? { lineNumber: line - 1, columnNumber: 0, line } : null; const name = script.sources.get(file); if (name === undefined) return null;
  const c = script.mappings.filter(m => m[2] === name && m[3] >= line - 1); if (!c.length) return null; const best = c.reduce((a, b) => b[3] < a[3] || b[3] === a[3] && (b[0] < a[0] || b[0] === a[0] && b[1] < a[1]) ? b : a); return { lineNumber: best[0], columnNumber: best[1], line: best[3] + 1 }; }
async function bind(file, script) { for (const bp of wanted.get(file) ?? []) { bp.remote ??= new Map(); if (bp.remote.has(script.url)) continue; const at = generated(script, file, bp.line); if (!at) continue;
    try { bp.remote.set(script.url, null); const r = await rpc("Debugger.setBreakpointByUrl", { lineNumber: at.lineNumber, columnNumber: at.columnNumber, url: script.url, ...(webkit ? { options: { condition: bp.condition ?? "" } } : { condition: bp.condition ?? "" }) });
      bp.remote.set(script.url, r.breakpointId); bp.verified = true; bp.line = at.line; event("breakpoint", { reason: "changed", breakpoint: { id: bp.id, verified: true, line: at.line } }); } catch (e) { bp.remote.delete(script.url); log(e.message); } } }
function where(loc) { const s = scripts.get(loc.scriptId), c = loc.columnNumber ?? 0; if (!s) return {}; const e = s.map?.findEntry(loc.lineNumber, c); if (e?.originalSource !== undefined) { const f = [...s.sources].find(([, n]) => n === e.originalSource || s.map.payload.sources.length === 1)?.[0]; return { file: f, line: e.originalLine + 1, column: e.originalColumn + 1 }; } return { file: s.file, name: s.url, line: loc.lineNumber + 1, column: c + 1 }; }
async function pausedAt(p) { await Promise.all([...scripts.values()].map(s => s.ready)); 
  if (onPaused) { const f = onPaused; onPaused = null; return f(p); }
  if (p.reason === "instrumentation" || p.data?.reason === "instrumentation") { for (const s of scripts.values()) for (const f of wanted.keys()) await bind(f, s); return rpc("Debugger.resume"); }
  frames = p.callFrames; const at = where(frames[0].location); // A step that stays on the same source line is not a step.
  if (stepping && at.file === stepping.file && at.line === stepping.line && frames.length === stepping.depth && stepping.left-- > 0) return rpc(stepping.method);
  const step = stepping; stepping = null; event("stopped", { reason: step ? "step" : p.reason === "exception" ? "exception" : "breakpoint", threadId: 1, allThreadsStopped: true }); }
const value = v => v === undefined ? "undefined" : v.type === "string" ? JSON.stringify(v.value) : v.type === "object" && v.value !== null && v.objectId ? v.description ?? v.className : String(v.value ?? v.description ?? v.subtype ?? v.type);
const variable = (name, v = {}) => ({ name, value: value(v), type: v.type, variablesReference: v.objectId ? refs.push(v.objectId) : 0 });
const freePort = () => new Promise(r => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
function finish(code) { if (ended) return; ended = true; if (code !== undefined) event("exited", { exitCode: code ?? 0 }); event("terminated"); }
async function startNode() { child = spawn(cfg.runtime ?? process.execPath, ["--inspect-brk=127.0.0.1:0", ...(cfg.runtimeArgs ?? []), cfg.program, ...(cfg.args ?? [])], { cwd: cfg.cwd, env: { ...process.env, ...cfg.env } }); pipe();
  const url = await new Promise((r, j) => { let t = ""; child.stderr.on("data", d => { t += d; const m = t.match(/ws:\/\/\S+/); if (m) r(m[0]); }); child.on("exit", () => j(new Error("Node exited before the debugger attached:\n" + t))); });
  await connect(url); const first = new Promise(r => onPaused = r); await rpc("Runtime.enable"); await rpc("Debugger.enable"); await rpc("Debugger.setInstrumentationBreakpoint", { instrumentation: "beforeScriptWithSourceMapExecution" }).catch(() => {}); await rpc("Runtime.runIfWaitingForDebugger"); await first; }
async function startTauri() { webkit = true; const port = cfg.port ?? await freePort(); if (!cfg.port) child = spawn(cfg.program, cfg.args ?? [], { cwd: cfg.cwd, env: { ...process.env, ...cfg.env, WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${port}` } }); if (child) pipe();
  let sock; for (let i = 0; i < 150 && !sock; i++) { await new Promise(r => setTimeout(r, 100)); try { sock = (await (await fetch(`http://127.0.0.1:${port}/`)).text()).match(/\/socket\/[^']+/)?.[0]; } catch {} } if (!sock) throw new Error("the window did not open an inspector");
  await connect(`ws://127.0.0.1:${port}${sock}`); await rpc("Inspector.enable"); await rpc("Runtime.enable"); await rpc("Page.enable"); await rpc("Debugger.enable"); await rpc("Debugger.setBreakpointsActive", { active: true }); await rpc("Inspector.initialized").catch(() => {}); }
function pipe() { event("process", { name: cfg.program, systemProcessId: child.pid, startMethod: "launch" }); child.stdout.on("data", d => event("output", { category: "stdout", output: String(d) })); child.stderr.on("data", d => /^(Debugger |For help|Waiting for the debugger)/m.test(d) || event("output", { category: "stderr", output: String(d) })); child.on("exit", c => finish(c)); }
const step = method => async () => { const at = where(frames[0].location); stepping = { ...at, depth: frames.length, method, left: 50 }; await rpc(method); };
const handlers = {
  initialize: () => ({ supportsConfigurationDoneRequest: true, supportsConditionalBreakpoints: true, supportsEvaluateForHovers: true }),
  async launch(a) { cfg = a; if (cfg.webRoot) cfg.webRoot = await realpath(cfg.webRoot); await (cfg.kind === "tauri" ? startTauri() : startNode()); event("initialized"); },
  async setBreakpoints(a) { const file = await realpath(a.source.path).catch(() => a.source.path); for (const old of wanted.get(file) ?? []) for (const id of old.remote?.values() ?? []) if (id) await rpc("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => {});
    wanted.set(file, (a.breakpoints ?? []).map(b => ({ id: ++bpId, line: b.line, condition: b.condition, verified: false }))); if (webkit && cfg.devUrl && file.startsWith(cfg.webRoot + "/") && ![...scripts.values()].some(s => s.file === file)) await prefetch(file); for (const s of [...scripts.values()]) { await s.ready; await bind(file, s); } return { breakpoints: wanted.get(file).map(({ id, verified, line }) => ({ id, verified, line })) }; },
  setExceptionBreakpoints: () => ({}),
  async configurationDone() { if (webkit) { if (cfg.stopOnLoad !== false) await rpc("Page.reload"); } else await rpc("Debugger.resume"); },
  threads: () => ({ threads: [{ id: 1, name: webkit ? "Tauri window" : "Node main thread" }] }),
  stackTrace: () => ({ totalFrames: frames.length, stackFrames: frames.map((f, i) => { const at = where(f.location); return { id: i + 1, name: f.functionName || "(anonymous)", line: at.line ?? 0, column: at.column ?? 0, source: at.file ? { name: path.basename(at.file), path: at.file } : { name: at.name ?? "internal" } }; }) }),
  scopes: a => ({ scopes: frames[a.frameId - 1].scopeChain.filter(s => s.type !== "global" && s.type !== "globalLexicalEnvironment").map(s => ({ name: s.type, variablesReference: refs.push(s.object.objectId), expensive: false })) }),
  async variables(a) { const r = await rpc("Runtime.getProperties", { objectId: refs[a.variablesReference - 1], ownProperties: true }); return { variables: (r.properties ?? r.result).filter(p => p.name !== "__proto__").map(p => variable(p.name, p.value)) }; },
  async evaluate(a) { const r = await rpc("Debugger.evaluateOnCallFrame", { callFrameId: frames[(a.frameId ?? 1) - 1].callFrameId, expression: a.expression }); if (r.exceptionDetails || r.wasThrown) throw new Error(value(r.result)); const v = variable("", r.result); return { result: v.value, variablesReference: v.variablesReference }; },
  continue: async () => { await rpc("Debugger.resume"); return { allThreadsContinued: true }; }, next: step("Debugger.stepOver"), stepIn: step("Debugger.stepInto"), stepOut: step("Debugger.stepOut"), pause: () => rpc("Debugger.pause").then(() => ({})),
  async disconnect() { ended = true; child?.kill("SIGTERM"); setTimeout(() => process.exit(0), 100); } };
let buf = Buffer.alloc(0); process.stdin.on("data", d => { buf = Buffer.concat([buf, d]); for (;;) { const h = buf.indexOf("\r\n\r\n"); if (h < 0) return; const n = +/Content-Length: (\d+)/i.exec(buf.subarray(0, h))[1]; if (buf.length < h + 4 + n) return; const m = JSON.parse(buf.subarray(h + 4, h + 4 + n)); buf = buf.subarray(h + 4 + n); run(m); } });
process.stdin.on("end", () => { child?.kill("SIGTERM"); process.exit(0); });
async function run(m) { const reply = o => emit({ type: "response", request_seq: m.seq, command: m.command, ...o }); try { const f = handlers[m.command]; if (!f) throw new Error("not supported"); reply({ success: true, body: await f(m.arguments ?? {}) ?? {} }); } catch (e) { reply({ success: false, message: e.message }); } }
