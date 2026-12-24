// Part D. Args: lane folder, project folder, label, server|none
import { launch, openSolution } from "./lib/harness.mjs"; import { editorOf } from "./lib/editor.mjs"; import { execFileSync as x } from "node:child_process"; import { readFileSync as rd, writeFileSync as wr, readdirSync, mkdirSync, rmSync } from "node:fs";
const [L, D, tag, mode] = process.argv.slice(2), sleep = ms => new Promise(r => setTimeout(r, ms)), shot = n => x("gnome-screenshot", ["-f", `${L}/shots/d-${tag}-${n}.png`]);
const F = { "src/area.ts": "export function area(size: number): number { return size; }\n", "src/use.ts": 'import { area } from "./area";\nexport const two = area(2);\n', "src/view.ts": 'import { area } from "./area";\nexport const three = area(3) + area(4);\n', "src/bad.ts": 'import { area } from "./area";\nconst wrong: string = area(2);\nconst n = area(1);\nn\n' };
rmSync(D, { recursive: true, force: true }); mkdirSync(`${D}/src`, { recursive: true }); for (const [f, t] of Object.entries(F)) if (mode !== "rename" || f !== "src/bad.ts") wr(`${D}/${f}`, t);
wr(`${D}/tsconfig.json`, '{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler" }, "include": ["src"] }\n'); wr(`${D}/lab.cln`, '[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["P.craidd"]\n'); wr(`${D}/P.craidd`, '[project]\nname = "P"\nlanguage = "typescript"\nroot = "."\n');
const files = ["src/area.ts", "src/use.ts", "src/view.ts"], disk = () => files.map(f => rd(`${D}/${f}`, "utf8")), orig = files.map(f => F[f]), zone = orig.map(t => t.replace(/\barea\b(?!")/g, "zone")).map(t => t.replace('"./zone"', '"./area"'));
const say = (n, ok, d) => console.log(ok ? "PASS" : "FAIL", tag, n, d ?? ""); console.log(tag, x("findmnt", ["-no", "FSTYPE", "-T", D], { encoding: "utf8" }).trim());
const app = await launch(`ts-${tag}`, { environment: { PATH: (mode === "none" ? "" : "/build/ts7bin:") + process.env.PATH } }), w = app.wd, ed = editorOf(app), save = async () => { await ed.focus(); await w.keys(["\uE009", "s"]); await sleep(1200); };
try {
  await openSolution(app, `${D}/lab.cln`, "lab"); await w.execute("window.__a=[];window.alert=m=>{window.__a.push(String(m))}"); await ed.open("src", "bad.ts");
  if (mode === "none") { const c = await ed.waitChip(/unavailable|missing|limited/); say("D3 status bar says what is missing", /typescript|tsc/i.test(c.title), JSON.stringify(c)); shot("no-server"); }
  else {
    await ed.waitChip(/^typescript$/); const p = await ed.waitProblems(t => /2322/.test(t), "2322"); say("error in Problems", p.split("2322").length === 2, JSON.stringify(p.replace(/\s+/g, " ").slice(0, 200)));
    await ed.goTo("2:24"); const h = await ed.hover(); say("hover", /area\(size: number\): number/.test(h), JSON.stringify(h.slice(0, 80))); shot("hover"); await ed.escape();
    await ed.goTo("4:2"); await w.keys("."); const l = await ed.complete(); say("completion", l.some(s => /^toFixed/.test(s)), l.length + " items"); shot("completion"); await ed.escape(); await w.keys("\uE003"); await sleep(300); await save();
    for (const [f, at] of [["use.ts", "2:20"], ["view.ts", "2:22"], ["area.ts", "1:18"], ["use.ts", "2:20"]]) { await ed.open("src", f); const t0 = Date.now(), tr = []; await ed.focus();
      let ok = null; while (ok === null && Date.now() - t0 < 14000) { await ed.goTo(at); await w.keys("\uE032"); await sleep(250); const v = (await ed.renaming()).replace(/\s+/g, " "), t = Date.now() - t0; tr.push(`${t}:${/not available/.test(v) ? "still starting" : v ? "ready" : "nothing"}`); if (v && !/not available/.test(v)) ok = t; await w.keys("\uE00C"); await sleep(150); }
      console.log("  open", f, "-> F2 ready after", ok, "ms; chip", (await ed.chip()).text, tr.join(" ")); }
  }
} catch (e) { console.log("ERROR", e.message.slice(0,300)); } finally { app.crashed = true; await app.close(); }
