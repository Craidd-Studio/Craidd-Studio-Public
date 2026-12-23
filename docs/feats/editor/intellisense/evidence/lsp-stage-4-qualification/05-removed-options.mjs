// Every option removed in TypeScript 7: what the server reports, against the CLIs of 5.8.3, 6.0.2 and 7.1.2.
// node 05-removed-options.mjs <scratch> <5.x tsc.js> <6.x tsc.js>
import { Server, write, brief, NO_ATA, sleep } from "./lsp-probe.mjs"; import path from "node:path"; import fs from "node:fs"; import { spawnSync } from "node:child_process";
const [, , scratch, five, six] = process.argv; const base = path.join(scratch, "options"); fs.rmSync(base, { recursive: true, force: true });
const cli = (cmd, args, cwd) => { const r = spawnSync(cmd, args, { cwd, encoding: "utf8" }); return (r.stdout.match(/TS\d+/g) ?? []).join(",") || "ok"; };
const E = { target: "es2020", module: "esnext", moduleResolution: "bundler" };
const cases = { "target es5": { ...E, target: "es5" }, baseUrl: { ...E, baseUrl: "./src" }, "baseUrl + paths": { ...E, baseUrl: ".", paths: { "lib/*": ["src/lib/*"] } }, "moduleResolution node": { ...E, moduleResolution: "node", paths: { "lib/*": ["./src/lib/*"] } }, "module amd": { target: "es2020", module: "amd" }, downlevelIteration: { ...E, downlevelIteration: true }, "esModuleInterop false": { ...E, esModuleInterop: false }, "alwaysStrict false": { ...E, alwaysStrict: false }, "no options at all": {}, "modern control": { ...E, paths: { "lib/*": ["./src/lib/*"] } } };
await Promise.all(Object.entries(cases).map(async ([name, o]) => {
  const alias = o.baseUrl || o.paths; const root = write(path.join(base, name.replace(/\W+/g, "-")), { "tsconfig.json": { compilerOptions: { ...o, noEmit: true }, include: ["src"] }, "src/a.ts": `import { x } from '${alias ? "lib/x" : "./lib/x"}';\nexport const y: number = x;\n`, "src/lib/x.ts": "export const x = 1;\n" });
  const s = await new Server(root, { settings: NO_ATA, acceptRegistration: true }).start(); const f = path.join(root, "src/a.ts"); s.open(f); const d = await s.diags(f); await sleep(1500);
  const pushed = [...s.push].flatMap(([u, d]) => d.map((x) => `${u.split("/").pop()}: TS${x.code} ${x.message.split("\n")[0]}`)); await s.request("shutdown"); s.notify("exit"); await s.done;
  console.log(name.padEnd(24), "| 5.8", cli("node", [five, "-p", "."], root), "| 6.0", cli("node", [six, "-p", "."], root), "| 7.1 CLI", cli(process.env.TS7, ["-p", "."], root), "| editor file", JSON.stringify(brief(d.items)), "| pushed", JSON.stringify(pushed));
}));
const root = write(path.join(base, "broken"), { "tsconfig.json": "{ \"compilerOptions\": { \"strict\": tru", "a.ts": "export const a: number = 'x';\n" }); const s = await new Server(root, { settings: NO_ATA, acceptRegistration: true }).start(); s.open(path.join(root, "a.ts")); await s.diags(path.join(root, "a.ts")); await sleep(1500); console.log("broken tsconfig pushed", [...s.push].map(([u, d]) => [u.split("/").pop(), brief(d)])); s.p.kill();
