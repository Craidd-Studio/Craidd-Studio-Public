// Every feature on a small mixed project: node 01-features.mjs <scratch>
import { Server, write, pos, brief, flat, NO_ATA, uri } from "./lsp-probe.mjs"; import path from "node:path"; import fs from "node:fs";
const root = path.join(process.argv[2], "features"); fs.rmSync(root, { recursive: true, force: true });
const body = (x) => `import { area } from './shape';\n\nconst size = area(2, 3);\nsize.toF\nconst broken${x} = area('no', 1);\narea(`;
write(root, { "tsconfig.json": { compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", allowJs: true, checkJs: true, strict: true, jsx: "preserve", noEmit: true }, include: ["src"] },
  "src/shape.ts": "/** Area of a box. */\nexport function area(width: number, height: number): number { return width * height; }\nexport const unusedElsewhere = 1;\n",
  "src/a.ts": body(""), "src/b.js": body(""), "src/c.tsx": "import { area } from './shape';\nexport const V = () => <p title={area('x', 1)}>hi</p>;\narea(", "src/d.jsx": "import { area } from './shape';\nexport const V = () => <p>{area('x', 1)}</p>;\narea(", "src/e.mts": body(""), "src/f.cjs": "const n = 'abc';\nn.toU\n" });
const s = await new Server(root, { settings: NO_ATA }).start();
console.log("init ms", Math.round(s.readyMs), JSON.stringify(s.init.serverInfo)); console.log("capabilities", JSON.stringify(s.init.capabilities));
for (const f of ["a.ts", "b.js", "c.tsx", "d.jsx", "e.mts", "f.cjs"]) {
  const p = path.join(root, "src", f); const t = s.open(p); console.log(`--- ${f}`);
  if (f === "f.cjs") { const c = await s.at("completion", p, pos(t, "n.toU", 5)); console.log("completion", flat(c.result).filter((i) => /^toU/.test(i.label)).map((i) => i.label).join()); continue; }
  const h = await s.at("hover", p, pos(t, "area('", 1)); console.log("hover", JSON.stringify(h.result?.contents?.value ?? h.result?.contents ?? h.error)?.slice(0, 160));
  const d = await s.at("definition", p, pos(t, "area('", 1)); console.log("definition", JSON.stringify(d.result)?.slice(0, 200));
  const sh = await s.at("signatureHelp", p, pos(t + "§", "§"), { context: { triggerKind: 2, triggerCharacter: "(", isRetrigger: false } }); console.log("signature", sh.result?.signatures?.[0]?.label ?? JSON.stringify(sh.error ?? sh.result));
  if (t.includes("size.toF")) { const c = await s.at("completion", p, pos(t, "size.toF", 8), { context: { triggerKind: 1 } }); const items = flat(c.result); const i = items.find((x) => x.label === "toFixed"); console.log("completion", items.length, "items; toFixed", JSON.stringify(i)); const r = await s.request("completionItem/resolve", i); console.log("resolve", JSON.stringify({ detail: r.result?.detail, doc: r.result?.documentation })?.slice(0, 220)); }
  console.log("diagnostics", brief((await s.diags(p)).items));
}
console.log("server requests", s.serverRequests.map((r) => r.method + (r.method.includes("register") ? " " + JSON.stringify(r.params).slice(0, 250) : r.params?.items ? " " + r.params.items.map((i) => i.section) : "")));
console.log("pushed", [...s.push].map(([u, d]) => [u.split("/").pop(), d.length])); console.log("logs", s.logs.slice(0, 6), "stderr", s.stderr.slice(0, 300)); console.log("stop", await s.stop());
