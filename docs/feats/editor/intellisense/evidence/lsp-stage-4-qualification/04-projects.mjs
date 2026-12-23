// What a user sees on 5.x / 6.x / 7.x projects, removed options, JavaScript, node_modules missing, nested tsconfigs.
import { Server, write, pos, brief, flat, NO_ATA, uri } from "./lsp-probe.mjs"; import path from "node:path"; import fs from "node:fs";
const base = path.join(process.argv[2], "projects"); fs.rmSync(base, { recursive: true, force: true });
const show = async (name, files, open, extra) => {
  const root = write(path.join(base, name.replace(/\W+/g, "-")), files); const s = await new Server(root, { settings: NO_ATA, acceptRegistration: true }).start(); const out = [`=== ${name}`];
  for (const f of open) { const p = path.join(root, f); s.open(p); const d = await s.diags(p); out.push(`${f}: ${JSON.stringify(brief(d.items))}`); }
  await extra?.(s, root, out);
  for (const [u, d] of s.push) if (d.length) out.push(`pushed on ${decodeURIComponent(u.replace(uri(root), ""))}: ${JSON.stringify(brief(d))} severity ${d.map((x) => x.severity)}`);
  await s.request("shutdown"); s.notify("exit"); await s.done; console.log(out.join("\n"));
};
const src = "import { x } from 'lib/x';\nexport const y: string = x;\nexport async function* g() { yield 1; }\n"; const X = { "src/lib/x.ts": "export const x = 1;\n" };
const opt = (o) => ({ "tsconfig.json": { compilerOptions: { strict: true, noEmit: true, ...o }, include: ["src"] }, "src/a.ts": src, ...X });
await Promise.all([
  ["5.x options: target es5", opt({ target: "es5", module: "esnext", moduleResolution: "bundler", paths: { "lib/*": ["./src/lib/*"] } }), ["src/a.ts"]],
  ["5.x options: baseUrl", opt({ target: "es2020", module: "esnext", moduleResolution: "bundler", baseUrl: "./src" }), ["src/a.ts"]],
  ["5.x options: moduleResolution node", opt({ target: "es2020", module: "commonjs", moduleResolution: "node", esModuleInterop: true, paths: { "lib/*": ["./src/lib/*"] } }), ["src/a.ts"]],
  ["6.x and 7.x: modern options", opt({ target: "es2022", module: "nodenext", paths: { "lib/*": ["./src/lib/*"] } }), ["src/a.ts"]],
  ["broken tsconfig", { "tsconfig.json": "{ \"compilerOptions\": { \"strict\": tru", "a.ts": "export const a: number = 'x';\n" }, ["a.ts"]],
  ["no tsconfig", { "a.ts": "import { b } from './b';\nconst n: number = b;\n", "b.ts": "export const b = 'x';\n" }, ["a.ts"]],
  ["js no config", { "a.js": "const { b } = require('./b');\nconst n = b.toFixed('x', 2);\nn.nope();\nfunction f( {\n", "b.js": "/** The answer. */\nexports.b = 42;\n" }, ["a.js"], async (s, r, o) => { const p = path.join(r, "a.js"); const t = fs.readFileSync(p, "utf8"); o.push("hover " + JSON.stringify((await s.at("hover", p, pos(t, "b.toF"))).result?.contents?.value)); o.push("completion " + flat((await s.at("completion", p, pos(t, "toFixed", 2))).result).slice(0, 4).map((i) => i.label)); }],
  ["js checkJs off", { "jsconfig.json": { compilerOptions: { checkJs: false } }, "a.js": "const n = (1).toFixed('x');\nn.nope();\n" }, ["a.js"]],
  ["js checkJs on", { "jsconfig.json": { compilerOptions: { checkJs: true } }, "a.js": "const n = (1).toFixed('x');\nn.nope();\n", "b.jsx": "/** @param {{name: string}} p */\nexport const Hi = (p) => p.name.toFixed();\n" }, ["a.js", "b.jsx"]],
  ["js ts-check comment", { "a.js": "// @ts-check\n(1).nope();\n" }, ["a.js"]],
  ["node_modules missing", { "package.json": { dependencies: { react: "^19" } }, "tsconfig.json": { compilerOptions: { module: "esnext", moduleResolution: "bundler", jsx: "react-jsx" } }, "a.tsx": "import { useState } from 'react';\nexport const A = () => { const [n] = useState(1); return <b>{n}</b>; };\n" }, ["a.tsx"]],
  ["references", { "tsconfig.json": { files: [], references: [{ path: "./core" }, { path: "./app" }] }, "core/tsconfig.json": { compilerOptions: { composite: true, strict: true, outDir: "out" } }, "core/c.ts": "export const c: number = 1;\n", "app/tsconfig.json": { compilerOptions: { composite: true, strict: false, outDir: "out" }, references: [{ path: "../core" }] }, "app/a.ts": "import { c } from '../core/c';\nconst s: string = c;\nfunction loose(x) { return x; }\nloose(s);\n" }, ["app/a.ts", "core/c.ts"], async (s, r, o) => { const p = path.join(r, "app/a.ts"); const t = fs.readFileSync(p, "utf8"); o.push("definition " + JSON.stringify((await s.at("definition", p, pos(t, "c;\n"))).result?.map((l) => l.uri.split("/").slice(-2).join("/")))); const q = path.join(r, "core/c.ts"); o.push("references " + (await s.at("references", q, pos(fs.readFileSync(q, "utf8"), "c:"), { context: { includeDeclaration: true } })).result?.map((l) => l.uri.split("/").slice(-2).join("/"))); }],
].map((a) => show(...a)));
