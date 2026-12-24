// Shorthand properties: does the value keep its name when the property is renamed, and the other way round?
import { test } from "node:test";
import { project, start, openSolution, sleep, options, note, typeCheck, at, ask, apply, saveTab } from "./lib.mjs";

const JSCONFIG = `{ "compilerOptions": { "checkJs": true, "noEmit": true, "module": "nodenext", "moduleResolution": "nodenext", "strict": false }, "include": ["src"] }\n`;
const TSCONFIG = `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler", "target": "es2022" }, "include": ["src"] }\n`;
const CJS = { "src/common.cjs": `function thrice(n) { return n * 3; }\nmodule.exports = { thrice };\n`, "src/need.cjs": `const lib = require("./common.cjs");\nlib.thrice(2);\nconst { thrice } = require("./common.cjs");\nthrice(1);\n` };
const TS = { "src/a.ts": `export function thrice(n: number) { return n * 3; }\n`, "src/b.ts": `import { thrice } from "./a";\nexport const api = { thrice };\nexport function make(width: number) { return { width }; }\n`, "src/c.ts": `import { api, make } from "./b";\napi.thrice(1);\nexport const w: number = make(2).width;\nconst { thrice } = api;\nthrice(3);\n` };
const CASES = [
  ["CommonJS, at lib.thrice", "javascript", CJS, "src/need.cjs", "lib.thrice", 1, 4, "triple"],
  ["CommonJS, at the function", "javascript", CJS, "src/common.cjs", "thrice(n)", 1, 0, "triple"],
  ["CommonJS, at the destructured use", "javascript", CJS, "src/need.cjs", "thrice(1)", 1, 0, "triple"],
  ["CommonJS, at the shorthand in module.exports", "javascript", CJS, "src/common.cjs", "{ thrice }", 1, 2, "triple"],
  ["TypeScript, at api.thrice", "typescript", TS, "src/c.ts", "api.thrice", 1, 4, "triple"],
  ["TypeScript, at the property in a returned shorthand", "typescript", TS, "src/c.ts", ".width", 1, 1, "breadth"],
  ["TypeScript, at the parameter used as shorthand", "typescript", TS, "src/b.ts", "width: number", 1, 0, "breadth"],
  ["TypeScript, at the exported function", "typescript", TS, "src/a.ts", "thrice(n", 1, 0, "triple"],
];

test("shorthand properties", { timeout: 600_000 }, async (t) => {
  for (const [title, language, files, file, needle, n, skip, name] of CASES) {
    const config = language === "javascript" ? { "jsconfig.json": JSCONFIG, "tsconfig.json": undefined } : {};
    const all = { ...files, ...(language === "javascript" ? { "jsconfig.json": JSCONFIG } : { "tsconfig.json": TSCONFIG }) };
    const lab = await project(t, all, { "Plain.craidd": language });
    if (language === "javascript") await lab.write("tsconfig.json", "").then(() => import("./lib.mjs")).then(({ unlink }) => unlink(lab.path("tsconfig.json")));
    const { app, ed } = await start(t, "v2-short");
    await openSolution(app, lab.cln, "lab");
    await ed.open(...file.split("/")); await ed.waitChip(/^typescript/); await sleep(2000);
    const check = () => typeCheck(lab.path(language === "javascript" ? "jsconfig.json" : "tsconfig.json")).replace(/\S*cui-v-\w+\//g, "").trim() || "clean";
    const before = check();
    const list = await ask(app, ed, at(files[file], needle, n, skip), name);
    if (!/Nothing has been changed yet/.test(list)) { note(title, { refused: list.replace(/\s+/g, " ") }); await app.close(); continue; }
    const open = [...list.matchAll(/^(\S+)\n\s*open$/gm)].map((m) => m[1]);
    await apply(app, ed);
    for (const f of open) await saveTab(app, ed, f.split("/").pop());
    note(title, { before, after: check(), texts: Object.fromEntries(await Promise.all(Object.keys(files).map(async (f) => [f, (await lab.read(f)) === files[f] ? "unchanged" : await lab.read(f)]))) });
    await app.screenshot(title.replace(/\W+/g, "-"));
    await app.close();
  }
});
