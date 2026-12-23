import { dap } from "./client.mjs"; const D = process.argv[2];
async function go(label, launch, file, line, condition) { const d = dap(); try { await d.send("initialize", { adapterID: "js" }); const l = d.send("launch", { kind: "node", cwd: D, ...launch }); await Promise.race([d.event("initialized"), l]); const b = await d.send("setBreakpoints", { source: { path: file }, breakpoints: [{ line, condition }] }); await d.send("configurationDone"); await l;
    await d.event("stopped", 6000); const a = await d.top(), v = await d.locals(a.id); const e = (await d.send("evaluate", { expression: "items.length", frameId: a.id }).catch(x => ({ result: x.message }))).result; const s = [];
    for (const k of ["next", "next", "stepOut"]) { await d.send(k, { threadId: 1 }); await d.event("stopped", 6000); s.push((await d.top()).at); }
    await d.send("setBreakpoints", { source: { path: file }, breakpoints: [] }); await d.send("continue", { threadId: 1 }); const x = await d.event("exited", 6000); console.log(label, "PASS", JSON.stringify({ stop: a.at, fn: a.fn, item: v.item, sum: v.sum, eval: e, steps: s, exit: x.exitCode, out: d.out.join("").trim().slice(-20) }));
  } catch (e) { console.log(label, "FAIL", e.message.slice(0, 600)); } finally { d.c.stdin.end(); } }
await go("ts direct", { program: "src/app.ts" }, D + "/src/app.ts", 7);
await go("ts condition", { program: "src/app.ts" }, D + "/src/app.ts", 7, "item.name === 'b'");
await go("compiled + map", { program: "out/app.js" }, D + "/src/app.ts", 7);
