// TypeScript shorthand and import renames after the CommonJS correction, which also runs on them.
import { test } from "node:test";
import { renameCase } from "./run-case.mjs";

const one = (text) => ({ "src/main.ts": text });
const LOCAL = `const width = 2;\nconst box = { width };\nconsole.log(box.width, width);\nexport {};\n`;
const TYPED = `interface Box { width: number }\nconst width = 2;\nconst box: Box = { width };\nconsole.log(box.width, width);\nexport {};\n`;
const PARAM = `function make(width: number) { return { width }; }\nconsole.log(make(3).width);\nexport {};\n`;
const DESTRUCT = `const box = { width: 4 };\nconst { width } = box;\nconsole.log(width + 1, box.width);\nexport {};\n`;
const ARG = `interface Box { width: number }\nfunction area({ width }: Box) { return width * 2; }\nconsole.log(area({ width: 5 }));\nexport {};\n`;
const TWO = { "src/a.ts": `export function thrice(n: number) { return n * 3; }\n`, "src/b.ts": `import { thrice } from "./a";\nexport const api = { thrice };\n`, "src/main.ts": `import { api } from "./b";\nimport { thrice } from "./a";\nconsole.log(api.thrice(1), thrice(2));\n` };

const CASES = {
  "local in a shorthand, from its declaration": { files: one(LOCAL), file: "src/main.ts", needle: "width = 2", name: "breadth" },
  "local in a shorthand, from the property read": { files: one(LOCAL), file: "src/main.ts", needle: "box.width", skip: 4, name: "breadth" },
  "local in a typed literal": { files: one(TYPED), file: "src/main.ts", needle: "width = 2", name: "breadth" },
  "interface property behind a typed literal": { files: one(TYPED), file: "src/main.ts", needle: "width: number", name: "breadth" },
  "parameter returned as shorthand": { files: one(PARAM), file: "src/main.ts", needle: "width: number", name: "breadth" },
  "destructured local, from its use": { files: one(DESTRUCT), file: "src/main.ts", needle: "width + 1", name: "breadth" },
  "destructured local, from the pattern": { files: one(DESTRUCT), file: "src/main.ts", needle: "{ width } =", skip: 2, name: "breadth" },
  "property behind a destructuring": { files: one(DESTRUCT), file: "src/main.ts", needle: "width: 4", name: "breadth" },
  "destructured parameter, from its use": { files: one(ARG), file: "src/main.ts", needle: "width * 2", name: "breadth" },
  "interface property of a destructured parameter": { files: one(ARG), file: "src/main.ts", needle: "width: number", name: "breadth" },
  "exported function held in an object: from the property": { files: TWO, file: "src/main.ts", needle: "api.thrice", skip: 4, name: "triple" },
  "exported function held in an object: from the function": { files: TWO, file: "src/a.ts", needle: "thrice(n", name: "triple" },
  "imported name: from a use": { files: TWO, file: "src/main.ts", needle: "thrice(2)", name: "triple" },
  "imported name: from the shorthand": { files: TWO, file: "src/b.ts", needle: "{ thrice };", skip: 2, name: "triple" },
};
test("TypeScript shorthand and import renames", { timeout: 900_000 }, async (t) => {
  for (const [title, spec] of Object.entries(CASES).filter(([k]) => !process.env.ONLY || new RegExp(process.env.ONLY).test(k))) await renameCase(t, "typescript", title, spec);
});
