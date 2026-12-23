// Positive controls for sources.test.mjs: the palette, references, symbols and fix selectors do find things.
import { test } from "node:test";
import assert from "node:assert/strict";
import { project, start, openSolution, sleep, WebDriver, options, TS7, note, TSCONFIG, UTIL, rows, commandList } from "./lib.mjs";

const USE = `import { addNumbers } from "./util";\nconst total = addNumbers(1, 2);\nexport const again = addNumbers(total, 2);\nclass Own { run() { this.count = 1; } }\nexport function f() { return new Own(); }\n`;
const P = { "Plain.craidd": "typescript" };
const noTsc = () => ({ PATH: process.env.PATH.split(":").filter((d) => !/npm-global|ts7/.test(d)).join(":") });

for (const [tag, environment] of [["server", { PATH: `${TS7}:${process.env.PATH}` }], ["fallback", noTsc()]]) {
  test(`controls (${tag}): references, symbols, palette and an in-file fix`, options, async (t) => {
    const lab = await project(t, { "tsconfig.json": TSCONFIG, "src/util.ts": UTIL, "src/use.ts": USE }, P);
    const { app, ed } = await start(t, `v-control-${tag}`, { environment });
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "util.ts"); await sleep(2000);
    await ed.open("src", "use.ts"); await sleep(4000);
    note(`${tag} palette "format"`, await commandList(app, ed, "format"));
    await ed.goTo("2:20"); await ed.focus(); await app.wd.keys(["\uE008", "\uE03C"]); await sleep(2500);
    note(`${tag} references`, await app.wd.execute(`return [...document.querySelectorAll(".zone-widget, .peekview-widget, .reference-zone-widget")].map((e) => e.innerText.replace(/\\s+/g, " ").slice(0, 400))`));
    await app.screenshot(`${tag}-references`); await ed.escape(); await ed.escape(); await sleep(500);
    await ed.goTo("2:2"); await ed.focus(); await app.wd.keys("\uE031"); await sleep(400); await app.wd.keys("\uE003", "@"); await sleep(1500);
    note(`${tag} symbols`, await app.wd.execute(`return [...document.querySelectorAll(".quick-input-list .monaco-list-row")].map((r) => (r.getAttribute("aria-label") || r.innerText).slice(0, 60))`));
    await app.screenshot(`${tag}-symbols`); await ed.escape();
    await ed.goTo("4:26");
    note(`${tag} in-file fix offered`, await ed.fixes().catch((e) => e.message.slice(0, 80)));
    await app.screenshot(`${tag}-fix`);
  });
}
