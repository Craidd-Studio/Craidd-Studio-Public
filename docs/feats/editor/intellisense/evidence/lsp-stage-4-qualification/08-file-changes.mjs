// didChangeWatchedFiles: correctness, bulk cost, npm install, and what the server would ask a watching client for.
// node 08-file-changes.mjs <scratch> <wizard project with node_modules>
import { Server, write, brief, NO_ATA, sleep, uri } from "./lsp-probe.mjs"; import path from "node:path"; import fs from "node:fs";
const [, , scratch, wizard] = process.argv; const base = path.join(scratch, "changes"); fs.rmSync(base, { recursive: true, force: true }); const o = { settings: NO_ATA, acceptRegistration: true };
const told = (s, list) => s.notify("workspace/didChangeWatchedFiles", { changes: list.map(([p, type]) => ({ uri: uri(p), type })) }); // 1 created, 2 changed, 3 deleted
const cfg = { "tsconfig.json": { compilerOptions: { module: "esnext", moduleResolution: "bundler", noEmit: true, jsx: "react-jsx" }, include: ["src"] } };
const sum = async (s, f) => { const d = await s.diags(f); return `${JSON.stringify(brief(d.items.filter((x) => x.severity === 1)))} in ${d.ms.toFixed(0)} ms`; };
{ // generated file, external edit, deletion, tsconfig
  const root = write(path.join(base, "gen"), { ...cfg, "src/a.ts": "import { v } from './gen';\nimport { b } from './b';\nconst n: number = v; const m: number = b;\n", "src/b.ts": "export const b = 1;\n" }); const f = path.join(root, "src/a.ts"), gen = path.join(root, "src/gen.ts"), b = path.join(root, "src/b.ts");
  const s = await new Server(root, o).start(); s.open(f); console.log("before generation", await sum(s, f));
  fs.writeFileSync(gen, "export const v = 1;\n"); fs.writeFileSync(b, "export const b = 'x';\n"); await sleep(1500); console.log("changed on disk, not told", await sum(s, f), "refreshes", s.refreshes);
  told(s, [[gen, 1], [b, 2]]); await sleep(500); console.log("told: created + changed", await sum(s, f), "refreshes", s.refreshes);
  fs.rmSync(gen); told(s, [[gen, 3]]); console.log("told: deleted", await sum(s, f));
  write(root, { "tsconfig.json": { compilerOptions: { ...cfg["tsconfig.json"].compilerOptions, noUnusedLocals: true }, include: ["src"] } }); told(s, [[path.join(root, "tsconfig.json"), 2]]); console.log("told: tsconfig", await sum(s, f)); 
  // a whole directory: only the directory itself reported
  write(root, { "src/made/k.ts": "export const k = 1;\n", "src/a.ts": "" }); s.change(f, "import { k } from './made/k';\nexport const z: string = k;\n"); console.log("new folder, not told", await sum(s, f)); told(s, [[path.join(root, "src/made"), 1]]); console.log("told: folder only", await sum(s, f)); s.p.kill();
}
for (const how of ["folder", "package-lock", "package.json", "every file"]) { // npm install while running
  const root = path.join(base, `npm-${how.replace(/\W/g, "")}`); fs.cpSync(wizard, root, { recursive: true, filter: (p) => !/node_modules|src-tauri/.test(p) }); const f = path.join(root, "src/main.tsx"); const s = await new Server(root, o).start(); s.open(f); const before = (await s.diags(f)).items.length;
  fs.cpSync(path.join(wizard, "node_modules"), path.join(root, "node_modules"), { recursive: true }); const nm = path.join(root, "node_modules");
  const files = how === "folder" ? [[nm, 1]] : how === "package-lock" ? [[path.join(nm, ".package-lock.json"), 1]] : how === "package.json" ? [[path.join(root, "package.json"), 2]] : fs.readdirSync(nm, { recursive: true }).map((x) => [path.join(nm, x), 1]);
  told(s, files); console.log(`npm install, reported as ${how} (${files.length}): ${before} problems before, after`, await sum(s, f)); s.p.kill();
}
for (const n of [100, 1000, 10000, 50000]) { // branch switch
  const files = Object.fromEntries(Array.from({ length: Math.min(n, 5000) }, (_, i) => [`src/m${i}.ts`, `export const v${i} = ${i};\n`])); const root = write(path.join(base, `bulk${n}`), { ...cfg, ...files, "src/a.ts": "import { v1 } from './m1';\nexport const q: number = v1;\n" }); const f = path.join(root, "src/a.ts"); const s = await new Server(root, o).start(); s.open(f); const cold = await s.diags(f); const m0 = s.mem().mb;
  for (const k of Object.keys(files)) fs.writeFileSync(path.join(root, k), files[k].replace("= ", "= 'x' + ")); const names = Object.keys(files); const at = performance.now(); told(s, Array.from({ length: n }, (_, i) => [path.join(root, i < names.length ? names[i] : `src/ignored/z${i}.txt`), 2])); const r = await sum(s, f); console.log(`bulk ${n} changes: cold ${cold.ms.toFixed(0)} ms, correct result ${(performance.now() - at).toFixed(0)} ms after sending`, r, `memory ${m0} -> ${s.mem().mb} MB, refreshes`, (await sleep(600), s.refreshes)); s.p.kill();
}
{ const s = await new Server(wizard, { ...o, caps: (c) => { c.workspace.didChangeWatchedFiles = { dynamicRegistration: true, relativePatternSupport: true }; } }).start(); s.open(path.join(wizard, "src/main.tsx")); await s.diags(path.join(wizard, "src/main.tsx")); await sleep(1500); console.log("a watching client would be asked for:"); for (const q of s.serverRequests) for (const r of q.params?.registrations ?? []) if (/Watched/.test(r.method)) console.log("  ", JSON.stringify(r.registerOptions).slice(0, 700)); s.p.kill(); }
