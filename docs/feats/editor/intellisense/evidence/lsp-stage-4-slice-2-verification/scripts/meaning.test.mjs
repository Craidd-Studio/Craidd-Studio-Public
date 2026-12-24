// Meaning and bytes: many kinds of name, each renamed in the IDE, saved, type checked, reverted and compared.
import { test } from "node:test";
import { project, start, openSolution, sleep, options, note, snapshot, differ, typeCheck, at, ask, apply, revert, saveFile, saveTab } from "./lib.mjs";

const M = `export function area(size: number) { return size; }
export default function main() { return area(1); }
export class Box { #secret = 1; width = 2; get secret() { return this.#secret; } }
export interface Sized { width: number }
export const sized: Sized = new Box();
export const viaString = sized["width"];
export const { width } = sized;
export enum Kind { One, Two }
export namespace NS { export const inner = 1; }
`;
const C = `import main, { area as zone2, Box, Kind, NS, sized } from "./m";
import type { Sized } from "./m";
export { area, Box as Carton } from "./m";
export const all = [main(), zone2(2), new Box().width, Kind.One, NS.inner, sized.width, sized["width"]];
export const copy: Sized = { width: 3 };
export const spread = ({ width }: Sized) => ({ width });
`;
const CARD = `declare global { namespace JSX { interface IntrinsicElements { div: { children?: unknown } } interface ElementChildrenAttribute { children: unknown } } }
export function Card(props: { title: string; children?: unknown }) { return <div>{props.title}</div>; }
`;
const PAGE = `import { Card } from "./card";
export const page = <Card title="x">
  <Card title="y" />
</Card>;
`;
const BYTES = {
  "src/bom.ts": `\uFEFFimport { area } from "./m";\nexport const b = area(1);\n`,
  "src/crlf.ts": `\uFEFFimport { area } from "./m";\r\n\r\nexport const c = area(1) + area(2);\r\n`,
  "src/uni.ts": `import { area } from "./m";\n// héllo wörld — 日本語 😀\nexport const 𝒳 = "😀é" + area(1) + area(2);`,
  "src/mixed.ts": `import { area } from "./m";\r\nexport const d = area(1);\nexport const e = area(2);\r\n`,
  "src/cr.ts": `import { area } from "./m";\rexport const f = area(1);\r`,
};
const FILES = { "src/m.ts": M, "src/c.ts": C, "src/card.tsx": CARD, "src/page.tsx": PAGE, ...BYTES,
  "src/s1.ts": `export const first = 1;\n`, "src/s2.ts": `export const taken = "two";\n`, "src/idx.ts": `export * from "./s1";\nexport * from "./s2";\n`,
  "src/star.ts": `import { first } from "./idx";\nexport const n: number = first;\n` };

const CASES = [
  ["function, from its declaration", "m.ts", at(M, "area"), "zone"],
  ["class, with a re-export alias", "m.ts", at(M, "Box"), "Crate"],
  ["interface property: shorthand, destructure, string access", "m.ts", at(M, "width: number"), "breadth"],
  ["private name", "m.ts", at(M, "#secret", 1, 2), "#hidden"],
  ["default export, from a use", "c.ts", at(C, "main()"), "begin"],
  ["import alias", "c.ts", at(C, "zone2"), "other"],
  ["enum member", "m.ts", at(M, "One"), "First"],
  ["namespace member", "m.ts", at(M, "inner"), "within"],
  ["JSX component, from its closing tag", "page.tsx", at(PAGE, "</Card", 1, 3), "Panel"],
  ["JSX prop", "page.tsx", at(PAGE, "title"), "heading"],
  ["clash with a name already in a listed file", "m.ts", at(M, "area"), "zone2"],
  ["clash through export *", "s1.ts", at(`export const first = 1;\n`, "first"), "taken"],
];

test("meaning, bytes and Revert, case by case", options, async (t) => {
  const lab = await project(t, FILES);
  const { app, ed } = await start(t, "v2-meaning");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
  note("type check before", typeCheck(lab.root) || "clean");
  const clean = await snapshot(lab.root);
  for (const [title, file, where, name] of CASES) {
    await ed.open("src", file); await ed.waitChip(/^typescript$/); await sleep(700);
    const list = await ask(app, ed, where, name);
    if (!/Nothing has been changed yet/.test(list)) { note(title, { refused: list }); await ed.press("Cancel").catch(() => ed.press("Close")); continue; }
    const said = await apply(app, ed);
    if (!/Renamed/.test(said)) { note(title, { list, said }); await ed.press("Cancel"); continue; }
    const open = [...list.matchAll(/src\/(\S+)\s+open/g)].map((m) => m[1]);
    for (const f of open) await saveTab(app, ed, f);
    const changed = differ(clean, await snapshot(lab.root));
    const check = typeCheck(lab.root);
    const texts = Object.fromEntries(await Promise.all(changed.map(async (f) => [f, await lab.read(f)])));
    note(title, { list: list.replace(/\s+/g, " "), changed, check: check.trim() || "clean" });
    note(`${title} texts`, texts);
    note(`${title} revert`, await revert(app, ed) || "(panel gone)");
    for (const f of open) await saveTab(app, ed, f);
    note(`${title} differs after revert and save`, differ(clean, await snapshot(lab.root)));
    await sleep(1000);
  }
});

test("Revert restores every byte, unopened files and the saved open one", options, async (t) => {
  const lab = await project(t, FILES);
  const { app, ed } = await start(t, "v2-bytes");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
  const clean = await snapshot(lab.root);
  const list = await ask(app, ed, at(M, "area"), "zone");
  const said = await apply(app, ed);
  await app.screenshot("bytes-done");
  note("list", list); note("said", said);
  await saveFile(app, ed, "src", "m.ts");
  note("changed on disk", differ(clean, await snapshot(lab.root)));
  for (const path of Object.keys(BYTES)) {
    const now = await lab.read(path), want = BYTES[path].replace(/\barea\b/g, "zone");
    note(`bytes ${path}`, now === want ? "only the name changed" : { now, want });
  }
  note("type check after", typeCheck(lab.root).trim() || "clean");
  const back = await revert(app, ed);
  note("revert says", back || "(panel gone)");
  await sleep(500);
  note("differs after Revert, before saving", differ(clean, await snapshot(lab.root)));
  await saveFile(app, ed, "src", "m.ts");
  note("differs after Revert and Save", differ(clean, await snapshot(lab.root)));
});
