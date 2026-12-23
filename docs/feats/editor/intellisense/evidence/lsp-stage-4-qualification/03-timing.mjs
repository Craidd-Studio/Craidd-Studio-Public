// Craidd's own source: node 03-timing.mjs <copy of Craidd> [runs]. Cold = new process, warm = repeat requests.
import { Server, pos, flat, NO_ATA, sleep, brief } from "./lsp-probe.mjs"; import path from "node:path"; import fs from "node:fs";
const root = process.argv[2], runs = +(process.argv[3] ?? 5); const f = path.join(root, "src/lib/lsp/bridge.ts"); const med = (a) => a.sort((x, y) => x - y)[a.length >> 1]; const fmt = (a) => { const s = [...a].sort((x, y) => x - y); return `median ${med(s).toFixed(1)} (min ${s[0].toFixed(1)}, max ${s.at(-1).toFixed(1)}) ms`; };
const all = {}; const add = (k, v) => (all[k] ??= []).push(v);
for (let i = 0; i < runs; i++) {
  const s = await new Server(root, { settings: NO_ATA, acceptRegistration: true }).start(); add("initialize", s.readyMs);
  const t = s.open(f); const p = pos(t, "tracker.bind(fileId, binding)", 9);
  const h = await s.at("hover", f, p); add("first hover, from spawn", performance.now() - s.t0); if (!h.result) throw new Error(JSON.stringify(h));
  const d = await s.diags(f); add("first diagnostics, from spawn", performance.now() - s.t0); if (!i) console.log("diagnostics", brief(d.items)); add("memory after first results, MB", s.mem().mb);
  for (let k = 0; k < 20; k++) {
    add("warm hover", (await s.at("hover", f, p)).ms); add("warm definition", (await s.at("definition", f, p)).ms);
    const c = await s.at("completion", f, p, { context: { triggerKind: 1 } }); add("warm member completion", c.ms); if (!i && !k) console.log("member items", flat(c.result).length);
    const g = pos(t, "tracker.bind(fileId, binding)", 3); const gc = await s.at("completion", f, g, { context: { triggerKind: 1 } }); add("warm global completion (with imports)", gc.ms); if (!i && !k) console.log("global items", flat(gc.result).length, "incomplete", gc.result?.isIncomplete, "bytes", JSON.stringify(gc.result).length);
    s.change(f, t + `\nconst probe${k}: number = "x";\n`); const e = await s.diags(f); add("edit, then diagnostics", e.ms); if (!e.items.some((x) => x.code === 2322)) throw new Error("edit not seen");
  }
  s.change(f, t); add("memory after 100 requests, MB", s.mem().mb);
  if (i === runs - 1) { // open every source file
    const files = fs.readdirSync(path.join(root, "src"), { recursive: true }).filter((x) => /\.tsx?$/.test(x)).map((x) => path.join(root, "src", x)); const a = performance.now(); let n = 0; for (const x of files) if (x !== f) s.open(x); for (const x of files) n += (await s.diags(x)).items.filter((y) => y.severity === 1).length; console.log(`all ${files.length} files open: ${Math.round(performance.now() - a)} ms, ${n} errors, ${s.mem().mb} MB`); await sleep(3000); console.log("after 3 s idle", s.mem().mb, "MB");
  }
  s.p.kill("SIGKILL"); await s.done;
}
for (const [k, v] of Object.entries(all)) console.log(k.padEnd(40), fmt(v), `n=${v.length}`);
