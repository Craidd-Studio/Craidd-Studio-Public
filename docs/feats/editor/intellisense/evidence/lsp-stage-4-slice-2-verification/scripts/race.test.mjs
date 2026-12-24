// A use added by another program after the list is shown, in a file that is not on it: how long must pass?
import { test } from "node:test";
import { project, start, openSolution, sleep, options, note, typeCheck, at, ask, apply, saveTab } from "./lib.mjs";

const M = `export function area(size: number) { return size; }\n`;
const use = `import { area } from "../m";\nexport const later = area(9);\n`;
const files = { "src/m.ts": M, "src/sub/u1.ts": `import { area } from "../m";\nexport const v = area(1);\n`, "src/sub/later.ts": `export const later = 1;\n` };
const KINDS = { "added to an existing file": "src/sub/later.ts", "in a new file": "src/sub/brand.ts", "in a new file in a new folder": "src/fresh/brand.ts" };

for (const [kind, path] of Object.entries(KINDS)) {
  test(`a use ${kind}`, { timeout: 600_000 }, async (t) => {
    const seen = [];
    for (const wait of [0, 100, 300, 600, 1000, 2000, 4000]) {
      const lab = await project(t, files);
      const { app, ed } = await start(t, "v2-race");
      await openSolution(app, lab.cln, "lab");
      await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
      await ask(app, ed, at(M, "area"), "zone");
      await lab.write(path, use);
      if (wait) await sleep(wait);
      const said = await apply(app, ed);
      const applied = /Renamed/.test(said);
      if (applied) await saveTab(app, ed, "m.ts");
      seen.push({ wait, applied, halfRenamed: applied && typeCheck(lab.root).includes("no exported member"), said: said.replace(/\s+/g, " ").slice(0, 90) });
      if (applied && wait === 0) await app.screenshot(`race-${kind.replace(/\W+/g, "-")}`);
      await app.close();
    }
    note(kind, seen);
  });
}
