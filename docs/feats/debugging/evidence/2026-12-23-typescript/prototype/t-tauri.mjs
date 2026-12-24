import { dap } from "./client.mjs"; const D = process.cwd(), file = D + "/src/main.tsx";
async function go(label, line, condition, body) { const d = dap(); const t0 = Date.now(); try { await d.send("initialize", { adapterID: "js" }); const l = d.send("launch", { kind: "tauri", program: D + "/src-tauri/target/debug/app", cwd: D + "/src-tauri", webRoot: D, devUrl: "http://127.0.0.1:1441" }); await d.event("initialized"); const ready = Date.now() - t0;
    await d.send("setBreakpoints", { source: { path: file }, breakpoints: [{ line, condition }] }); await d.send("configurationDone"); await l; await d.event("stopped", 12000); const a = await d.top(); console.log(label, "PASS", JSON.stringify({ readyMs: ready, stop: a.at, fn: a.fn, vars: await d.locals(a.id), ...(await body?.(d, a)) }).slice(0, 700));
  } catch (e) { console.log(label, "FAIL", e.message.slice(0, 700)); } finally { await d.send("disconnect").catch(() => {}); d.c.stdin.end(); } }
const steps = async (d, a) => { const s = []; for (const k of ["next", "next", "stepOut"]) { await d.send(k, { threadId: 1 }); await d.event("stopped", 6000); s.push((await d.top()).at); } const e = await d.send("evaluate", { expression: "1+1", frameId: 1 }); return { steps: s, eval: e.result }; };
const which = process.argv[2];
if (which !== "2") await go("line in a function", 11, undefined, steps);
if (which !== "1") { await go("condition", 11, "round === 3 && item.name === 'b'"); await go("first lines of the page", 30, undefined); }
