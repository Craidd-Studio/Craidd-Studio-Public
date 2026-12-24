// A broken tsconfig.json, and a TypeScript 5 project that uses baseUrl.
import { test } from "node:test";
import assert from "node:assert/strict";
import { project, start, openSolution, sleep, WebDriver, options, note, UTIL, rows, chip } from "./lib.mjs";

const P = { "Plain.craidd": "typescript" };
const SRC = { "src/util.ts": UTIL, "src/use.ts": `import { addNumbers } from "./util";\nexport const total: string = addNumbers(1, 2);\n` };
const GOOD = `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler" }, "include": ["src"] }\n`;

for (const [tag, broken] of [
  ["syntax", `{ "compilerOptions": { "strict": true, , }, "include": ["src"\n`],
  ["garbage", `this is not json at all\n`],
  ["extends-missing", `{ "extends": "./no-such.json", "include": ["src"] }\n`],
  ["bad-option", `{ "compilerOptions": { "module": "nonsense", "strictt": true }, "include": ["src"] }\n`],
]) {
  test(`broken tsconfig (${tag}): the user is told, nothing crashes, and fixing it recovers`, options, async (t) => {
    const lab = await project(t, { ...SRC, "tsconfig.json": broken }, P);
    const { app, ed } = await start(t, `v-tsconfig-${tag}`);
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "use.ts"); await ed.waitChip(/^typescript/); await sleep(4000);
    const closed = { chip: await chip(ed), squiggles: await ed.squiggles(), rows: await rows(ed) };
    note(`${tag}, tsconfig not open`, closed);
    await app.screenshot("broken-use");
    await ed.open("tsconfig.json"); await sleep(3000);
    note(`${tag}, tsconfig open`, { chip: (await chip(ed)).text, squiggles: await ed.squiggles(), rows: await rows(ed) });
    await app.screenshot("broken-tsconfig");
    await ed.open("src", "use.ts"); await lab.write("tsconfig.json", GOOD); await sleep(5000);
    const fixed = { chip: (await chip(ed)).text, squiggles: await ed.squiggles(), rows: await rows(ed) };
    note(`${tag}, fixed on disk`, fixed);
    assert.equal(fixed.squiggles, 1);
    assert.match(fixed.rows, /2322/);
    assert.match(closed.rows + closed.chip.title, /tsconfig/i, "nothing says the tsconfig is broken");
  });
}

const BASEURL = `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler", "baseUrl": "src" }, "include": ["src"] }\n`;
const FILES5 = {
  "src/lib/math.ts": `export const two = 2;\n`,
  "src/use.ts": `import { two } from "lib/math";\nexport const n: number = two;\n`,
  "package.json": `{ "name": "lab", "devDependencies": { "typescript": "~5.8.3" } }\n`,
};
const INSTALLED = { "node_modules/typescript/package.json": `{ "name": "typescript", "version": "5.8.3" }` };
for (const [tag, extra] of [
  ["installed", { ...INSTALLED, "tsconfig.json": BASEURL }],
  ["not-installed", { "tsconfig.json": BASEURL }],
  ["via-extends", { ...INSTALLED, "tsconfig.base.json": BASEURL.replace(`, "include": ["src"]`, "").replace(`"src"`, `"./src"`), "tsconfig.json": `{ "extends": "./tsconfig.base.json", "include": ["src"] }\n` }],
  ["monorepo-root", { "tsconfig.json": BASEURL, "node_modules/.keep": "", "package.json": `{ "name": "lab" }\n` }],
]) {
  test(`TypeScript 5 with baseUrl (${tag}): the chip explains the false import error`, options, async (t) => {
    const lab = await project(t, { ...FILES5, ...extra }, P);
    const { app, ed } = await start(t, `v-baseurl-${tag}`);
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "use.ts"); await ed.waitChip(/^typescript/); await sleep(5000);
    const found = { chip: await chip(ed), squiggles: await ed.squiggles(), rows: await rows(ed) };
    note(`baseUrl ${tag}`, found);
    await app.screenshot("baseurl");
    await ed.goTo("1:1"); await sleep(300);
    assert.match(found.chip.title, /TypeScript 7 ignores this project's baseUrl/);
    await ed.open("tsconfig.json"); await sleep(2000);
    note(`baseUrl ${tag}, tsconfig open`, { squiggles: await ed.squiggles(), rows: await rows(ed) });
    await app.screenshot("baseurl-tsconfig");
  });
}
