// Byte-order mark and saved bytes: typing at the start, middle and end, in the first file and later ones.
import { test } from "node:test";
import { project, start, openSolution, sleep, note, tabs, clickTab, saveTab, WebDriver } from "./lib.mjs";
import { readFile } from "node:fs/promises";

const MARK = "\uFEFF", show = (s) => JSON.stringify(s).replaceAll(MARK, "[MARK]");
const dots = async (app) => (await tabs(app)).filter((t) => /\[/.test(t)).map((t) => t.replace(/ \*$/, ""));

// name: [mark, line ending, final newline]; a is the first file of the window.
const KINDS = { a: [MARK, "\n", true], b: [MARK, "\n", true], c: ["", "\n", true], d: [MARK, "\r\n", false], e: ["", "\r\n", false] };

for (const text of ["identical", "different"]) for (const where of ["start", "middle", "end"]) for (const first of ["marked", "plain"]) {
  test(`${text} text, typing at the ${where}, first file ${first}`, { timeout: 200_000 }, async (t) => {
    const order = first === "marked" ? ["a", "b", "c", "d", "e"] : ["c", "a", "b", "d", "e"];
    const lines = (f) => ["one", "two", text === "identical" ? "three" : `three ${f}`];
    const original = Object.fromEntries(Object.entries(KINDS).map(([f, [mark, eol, final]]) => [f, mark + lines(f).join(eol) + (final ? eol : "")]));
    const expected = (f) => {
      const [mark, eol, final] = KINDS[f], l = lines(f);
      if (where === "start") l[0] = `x${l[0]}`;
      if (where === "middle") l[1] = "txwo";
      if (where === "end" && !final) l[2] += "x";
      return mark + l.join(eol) + (final ? eol : "") + (where === "end" && final ? "x" : "");
    };
    const lab = await project(t, Object.fromEntries(Object.entries(original).map(([f, s]) => [`src/${f}.txt`, s])));
    const { app, ed } = await start(t, "v3-bytes");
    await openSolution(app, lab.cln, "lab");
    const disk = (f) => readFile(lab.path(`src/${f}.txt`), "utf8");
    for (const f of order) { await ed.open("src", `${f}.txt`); await sleep(500); }
    for (const f of order) await clickTab(app, `${f}.txt`);
    const faults = [];
    if ((await dots(app)).length) faults.push(`dots after opening: ${await dots(app)}`);
    for (const f of order) {
      await clickTab(app, `${f}.txt`);
      const at = where === "start" ? "1:1" : where === "middle" ? "2:2" : KINDS[f][2] ? "4:1" : "3:99";
      await ed.goTo(at); await app.wd.keys("x"); await sleep(250);
      if (!(await dots(app)).some((d) => d.startsWith(`${f}.txt`))) faults.push(`${f}: no unsaved dot after typing`);
      await saveTab(app, ed, `${f}.txt`);
      if (await disk(f) !== expected(f)) faults.push(`${f}: saved ${show(await disk(f))}, expected ${show(expected(f))}`);
    }
    await sleep(3000);
    for (const f of order) await clickTab(app, `${f}.txt`);
    if ((await dots(app)).length) faults.push(`dots after saving: ${await dots(app)}`);
    for (const f of order) {   // delete the x again: the file must be byte for byte as it began
      await clickTab(app, `${f}.txt`);
      const back = where === "start" ? "1:2" : where === "middle" ? "2:3" : KINDS[f][2] ? "4:2" : "3:99";
      await ed.goTo(back); await app.wd.keys("\uE003"); await sleep(250); await saveTab(app, ed, `${f}.txt`);
      if (await disk(f) !== original[f]) faults.push(`${f}: after deleting, ${show(await disk(f))}, began ${show(original[f])}`);
    }
    if ((await dots(app)).length) faults.push(`dots at the end: ${await dots(app)}`);
    note(t.name, faults.length ? faults : "all five files exact, no false dot");
  });
}
