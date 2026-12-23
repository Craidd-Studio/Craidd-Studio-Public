// Breakpoint in a WebKitGTK page through WEBKIT_INSPECTOR_HTTP_SERVER (WebKit inspector protocol).
const port = process.argv[2], html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
const path = html.match(/\/socket\/[^']+/)[0]; const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
let outer = 0, inner = 0, target, seen = new Set(); const wait = new Map(), scripts = new Map(); let paused, gotTarget;
const targetReady = new Promise(r => gotTarget = r), next = () => new Promise(r => paused = r);
ws.onmessage = async e => { const m = JSON.parse(typeof e.data === "string" ? e.data : await e.data.text()); 
  if (m.method === "Target.targetCreated") { target = m.params.targetInfo.targetId; gotTarget(); console.log("target", m.params.targetInfo.type); }
  if (m.method === "Target.dispatchMessageFromTarget") { const i = JSON.parse(m.params.message); if (i.id) wait.get(i.id)?.(i); else { seen.add(i.method); if (i.method === "Debugger.scriptParsed") scripts.set(i.params.scriptId, i.params); if (i.method === "Debugger.paused") paused?.(i.params); } } };
ws.onerror = e => console.log("ws error", e.message);
await new Promise(r => ws.onopen = r); console.log("connected", path);
await Promise.race([targetReady, new Promise(r => setTimeout(r, 3000))]);
const send = (method, params = {}) => new Promise(r => { const id = ++inner; wait.set(id, r); ws.send(JSON.stringify({ id: ++outer, method: "Target.sendMessageToTarget", params: { targetId: target, message: JSON.stringify({ id, method, params }) } })); setTimeout(() => r({ timeout: method }), 3000); });
await send("Inspector.enable"); await send("Runtime.enable"); await send("Debugger.enable"); await send("Debugger.setBreakpointsActive", { active: true });
const hit = next(); const bp = await send("Debugger.setBreakpointByUrl", { lineNumber: 3, urlRegex: "page\\.html$" }); console.log("bp", JSON.stringify(bp).slice(0, 260));
const p = await Promise.race([hit, new Promise(r => setTimeout(() => r(null), 4000))]);
if (!p) console.log("NOT HIT", [...seen]); else { const f = p.callFrames[0];
  const v = await send("Debugger.evaluateOnCallFrame", { callFrameId: f.callFrameId, expression: "JSON.stringify({n,doubled})" });
  const s = next(); await send("Debugger.stepOver"); const q = await Promise.race([s, new Promise(r => setTimeout(() => r(null), 3000))]);
  console.log(JSON.stringify({ reason: p.reason, fn: f.functionName, line: f.location.lineNumber + 1, frames: p.callFrames.length, vars: v.result?.result?.value, thenLine: q && q.callFrames[0].location.lineNumber + 1 }));
  console.log("resume", JSON.stringify(await send("Debugger.resume"))); }
ws.close(); process.exit(0);
