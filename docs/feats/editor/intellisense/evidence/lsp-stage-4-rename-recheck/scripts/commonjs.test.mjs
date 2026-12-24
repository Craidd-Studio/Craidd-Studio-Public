// CommonJS: from every kind of place, the program still works, or the rename is refused.
import { test } from "node:test";
import { renameCase } from "./run-case.mjs";

const COMMON = `function thrice(n) { return n * 3; }\nmodule.exports = { thrice };\n`;
const MAIN = `const lib = require("./common.cjs");\nconsole.log(lib.thrice(2));\nconst { thrice } = require("./common.cjs");\nconsole.log(thrice(1));\n`;
const A = { "src/common.cjs": COMMON, "src/main.cjs": MAIN };
const EXPORTS = `exports.quad = function (n) { return n * 4; };\n`;
const USEQ = `const lib = require("./common.cjs");\nconsole.log(lib.quad(2));\nconst { quad } = require("./common.cjs");\nconsole.log(quad(1));\n`;
const B = { "src/common.cjs": EXPORTS, "src/main.cjs": USEQ };
const NAMED = `function quad(n) { return n * 4; }\nexports.quad = quad;\n`;
const DOTTED = `module.exports.quad = (n) => n * 4;\n`;
const INDEX = { "src/common.cjs": COMMON, "src/index.cjs": `const { thrice } = require("./common.cjs");\nmodule.exports = { thrice };\n`, "src/main.cjs": `const api = require("./index.cjs");\nconsole.log(api.thrice(2));\n` };
const OBJECT = { "src/common.cjs": `function thrice(n) { return n * 3; }\nconst api = { thrice };\nmodule.exports = api;\n`, "src/main.cjs": `const api = require("./common.cjs");\nconsole.log(api.thrice(2));\n` };
const LOCAL = { "src/main.cjs": `const width = 2;\nconst box = { width };\nconsole.log(box.width, width);\n` };
const DESTRUCT = { "src/common.cjs": `module.exports = { width: 4 };\n`, "src/main.cjs": `const { width } = require("./common.cjs");\nconsole.log(width + 1);\n` };

const CASES = {
  "shorthand: from a use": { files: A, file: "src/main.cjs", needle: "lib.thrice", skip: 4, name: "triple" },
  "shorthand: from a use, declaring file open": { files: A, file: "src/main.cjs", needle: "lib.thrice", skip: 4, name: "triple", open: ["src/common.cjs"] },
  "shorthand: from the function": { files: A, file: "src/common.cjs", needle: "thrice(n)", name: "triple" },
  "shorthand: from module.exports": { files: A, file: "src/common.cjs", needle: "{ thrice }", skip: 2, name: "triple" },
  "shorthand: from a destructured use": { files: A, file: "src/main.cjs", needle: "thrice(1)", name: "triple" },
  "shorthand: from the require binding": { files: A, file: "src/main.cjs", needle: "{ thrice }", skip: 2, name: "triple" },
  "exports.name: from a use, declaring file not open": { files: B, file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four" },
  "exports.name: from a use, declaring file open": { files: B, file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four", open: ["src/common.cjs"] },
  "exports.name: from the definition": { files: B, file: "src/common.cjs", needle: "exports.quad", skip: 8, name: "four" },
  "exports.name: from the require binding": { files: B, file: "src/main.cjs", needle: "{ quad }", skip: 2, name: "four" },
  "exports.name: from a destructured use": { files: B, file: "src/main.cjs", needle: "quad(1)", name: "four" },
  "exports.name = name: from a use": { files: { "src/common.cjs": NAMED, "src/main.cjs": USEQ }, file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four" },
  "exports.name = name: from the function": { files: { "src/common.cjs": NAMED, "src/main.cjs": USEQ }, file: "src/common.cjs", needle: "function quad", skip: 9, name: "four" },
  "exports.name = name: from the right side": { files: { "src/common.cjs": NAMED, "src/main.cjs": USEQ }, file: "src/common.cjs", needle: "= quad", skip: 2, name: "four" },
  "module.exports.name: from a use": { files: { "src/common.cjs": DOTTED, "src/main.cjs": USEQ }, file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four" },
  "re-exported: from the last use": { files: INDEX, file: "src/main.cjs", needle: "api.thrice", skip: 4, name: "triple" },
  "re-exported: from the function": { files: INDEX, file: "src/common.cjs", needle: "thrice(n)", name: "triple" },
  "exported object: from a use": { files: OBJECT, file: "src/main.cjs", needle: "api.thrice", skip: 4, name: "triple" },
  "local variable in a shorthand": { files: LOCAL, file: "src/main.cjs", needle: "width = 2", name: "breadth" },
  "destructured require: from the later use": { files: DESTRUCT, file: "src/main.cjs", needle: "width + 1", name: "breadth" },
};
const Q = (common) => ({ "src/common.cjs": common, "src/main.cjs": USEQ });
const EDGE = {
  "exports[\"name\"]: from a use": { files: Q(`exports["quad"] = function (n) { return n * 4; };\n`), file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four" },
  "exports[\"name\"]: from the definition": { files: Q(`exports["quad"] = function (n) { return n * 4; };\n`), file: "src/common.cjs", needle: `"quad"`, skip: 2, name: "four" },
  "exports split over two lines: from the definition": { files: Q(`exports\n  .quad = (n) => n * 4;\n`), file: "src/common.cjs", needle: ".quad", skip: 1, name: "four" },
  "exports.name used in its own file: from that use": { files: Q(`exports.quad = (n) => n * 4;\nexports.twice = (n) => exports.quad(n) / 2;\n`), file: "src/common.cjs", needle: "exports.quad(n)", skip: 8, name: "four" },
  "chained exports: from the definition": { files: Q(`exports.quad = exports.other = (n) => n * 4;\n`), file: "src/common.cjs", needle: "exports.quad", skip: 8, name: "four" },
  "a comment before the equals sign": { files: Q(`exports.quad /* the main one */ = (n) => n * 4;\n`), file: "src/common.cjs", needle: "exports.quad", skip: 8, name: "four" },
  "value on the next line after exports.name": { files: Q(`exports.quad\n  = (n) => n * 4;\n`), file: "src/common.cjs", needle: "exports.quad", skip: 8, name: "four" },
  "Object.assign onto module.exports: from a use": { files: Q(`function quad(n) { return n * 4; }\nObject.assign(module.exports, { quad });\n`), file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four" },
  "module.exports = { name: function }: from a use": { files: Q(`module.exports = { quad: function (n) { return n * 4; } };\n`), file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four" },
  "two shorthands, one renamed": { files: Q(`function quad(n) { return n * 4; }\nfunction other() {}\nmodule.exports = { quad, other };\n`), file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four" },
};
for (const [layout, common] of [["split", `exports\n  .quad = (n) => n * 4;\n`], ["comment", `exports.quad /* the main one */ = (n) => n * 4;\n`], ["next line", `exports.quad\n  = (n) => n * 4;\n`]]) {
  EDGE[`layout ${layout}: from a use`] = { files: Q(common), file: "src/main.cjs", needle: "lib.quad", skip: 4, name: "four" };
}
Object.assign(CASES, EDGE);
test("CommonJS renames", { timeout: 900_000 }, async (t) => {
  for (const [title, spec] of Object.entries(CASES).filter(([k]) => !process.env.ONLY || new RegExp(process.env.ONLY).test(k))) await renameCase(t, "javascript", title, spec);
});
