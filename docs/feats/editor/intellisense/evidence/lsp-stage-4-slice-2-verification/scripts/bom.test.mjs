// The byte-order mark of an open file: a real edit and save, against a rename and save.
import { test } from "node:test";
import { project, start, openSolution, sleep, options, note, at, ask, apply, saveTab, clickTab, stat, WebDriver, join } from "./lib.mjs";
import { readFile } from "node:fs/promises";

const M = `export function area(size: number) { return size; }\n`;
const u = (n) => `import { area } from "./m";\nexport const v${n} = area(${n});\n`;
const files = () => ({ "src/m.ts": M, "src/lf.ts": `\uFEFF${u(1)}`, "src/crlf.ts": `\uFEFF${u(2).replaceAll("\n", "\r\n")}`, "src/lf2.ts": `\uFEFF${u(3)}` });
const NAMES = ["lf.ts", "crlf.ts", "lf2.ts"];
const marks = async (lab) => Object.fromEntries(await Promise.all(NAMES.map(async (f) => [f, (await readFile(lab.path(`src/${f}`))).subarray(0, 3).toString("hex") === "efbbbf" ? "has mark" : "NO MARK"])));

for (const how of ["CONTROL type a line and save", "rename and save"]) {
  test(how, options, async (t) => {
    const lab = await project(t, files());
    const { app, ed } = await start(t, "v2-bom");
    await openSolution(app, lab.cln, "lab");
    for (const f of NAMES) { await ed.open("src", f); await sleep(700); }
    await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
    note("before", await marks(lab));
    if (how.startsWith("CONTROL")) {
      for (const f of NAMES) { await clickTab(app, f); await ed.goTo("3:1"); await app.wd.keys(..."// typed"); await sleep(600); await saveTab(app, ed, f); }
    } else {
      await ask(app, ed, at(M, "area"), "zone");
      note("said", await apply(app, ed));
      for (const f of ["m.ts", ...NAMES]) await saveTab(app, ed, f);
    }
    note("after", await marks(lab));
    note("text", await Promise.all(NAMES.map((f) => lab.read(`src/${f}`).then((s) => JSON.stringify(s.slice(0, 30))))));
  });
}

// Which file loses the mark: vary the order they are opened in, and open nothing else first.
for (const [title, order] of [["lf2 first", ["lf2.ts", "lf.ts", "crlf.ts"]], ["crlf first", ["crlf.ts", "lf.ts", "lf2.ts"]], ["m.ts first", ["m.ts", "lf.ts", "lf2.ts", "crlf.ts"]]]) {
  test(`rename and save, ${title}`, options, async (t) => {
    const lab = await project(t, files());
    const { app, ed } = await start(t, "v2-bom-order");
    await openSolution(app, lab.cln, "lab");
    for (const f of order) { await ed.open("src", f); await sleep(900); }
    await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
    await ask(app, ed, at(M, "area"), "zone");
    note("said", (await apply(app, ed)).split("\n")[0]);
    for (const f of ["m.ts", ...order.filter((f) => f !== "m.ts")]) await saveTab(app, ed, f);
    note(`${title} order`, order); note(`${title} after`, await marks(lab));
  });
}
