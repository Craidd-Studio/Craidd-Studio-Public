// What F2 alone says where the case script got no answer.
import { test } from "node:test";
import { project, start, openSolution, sleep, note, snapshot, differ, at, F2 } from "./lib.mjs";

const USE = `const lib = require("./common.cjs");\nconsole.log(lib.quad(2));\n`;
const CASES = [
  ["exports[\"name\"], from a use", `exports["quad"] = function (n) { return n * 4; };\n`, "main.cjs", "lib.quad", 4],
  ["exports[\"name\"], from the definition", `exports["quad"] = function (n) { return n * 4; };\n`, "common.cjs", `"quad"`, 2],
  ["Object.assign, from a use", `function quad(n) { return n * 4; }\nObject.assign(module.exports, { quad });\n`, "main.cjs", "lib.quad", 4],
];
test("F2 alone", { timeout: 300_000 }, async (t) => {
  for (const [title, common, file, needle, skip] of CASES) {
    const lab = await project(t, { "src/common.cjs": common, "src/main.cjs": USE, "jsconfig.json": `{ "compilerOptions": { "checkJs": true, "noEmit": true, "module": "nodenext" }, "include": ["src"] }\n` }, { "Plain.craidd": "javascript" });
    const { app, ed } = await start(t, "v3-f2");
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", file); await ed.waitChip(/^typescript/); await sleep(2500);
    const clean = await snapshot(lab.root);
    await ed.goTo(at(file === "main.cjs" ? USE : common, needle, 1, skip)); await app.wd.keys(F2); await sleep(1500);
    note(title, { dialog: (await ed.renaming()).replace(/\s+/g, " ") || "(nothing)", changed: differ(clean, await snapshot(lab.root)) });
    await app.close();
  }
});
