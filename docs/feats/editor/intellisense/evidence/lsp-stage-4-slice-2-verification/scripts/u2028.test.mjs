// U+2028 and U+2029 end a line for TypeScript but not for Craidd's offsets or Monaco's lines.
import { test } from "node:test";
import { project, start, openSolution, sleep, options, note, snapshot, differ, typeCheck, at, ask, apply, saveTab, tabs, clickTab } from "./lib.mjs";

const M = `export function area(size: number) { return size; }\n`;
const USE = (sep, name) => `import { area } from "./m";\nexport const s${name} = "x${sep}y";\nexport const one${name} = area(1);\n// ${".".repeat(19 + name.length - 3)}area stays in this comment\n`;

for (const [code, sep] of [["2028", "\u2028"], ["2029", "\u2029"]]) {
  for (const open of [false, true]) {
    test(`U+${code} in a string above a use, file ${open ? "open" : "not open"}`, options, async (t) => {
      const lab = await project(t, { "src/m.ts": M, "src/u.ts": USE(sep, "") });
      const { app, ed } = await start(t, `v2-${code}-${open}`);
      await openSolution(app, lab.cln, "lab");
      if (open) { await ed.open("src", "u.ts"); await sleep(1000); }
      await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
      note("type check before", typeCheck(lab.root).trim() || "clean");
      const clean = await snapshot(lab.root);
      const list = await ask(app, ed, at(M, "area"), "zone");
      note("list", list);
      await app.screenshot("list");
      if (!/Nothing has been changed yet/.test(list)) return;
      const said = await apply(app, ed);
      note("said", said); note("tabs", await tabs(app));
      await saveTab(app, ed, "m.ts");
      if (open) await saveTab(app, ed, "u.ts");
      note("changed", differ(clean, await snapshot(lab.root)));
      note("u.ts after", JSON.stringify(await lab.read("src/u.ts")));
      note("type check after", typeCheck(lab.root).trim() || "clean");
    });
  }
}
