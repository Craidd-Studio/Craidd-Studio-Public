// Language servers in the real IDE: TypeScript 7 (Stage 4, V-T1 to V-T5), with Rust and C++ checked again beside it.
// Opt-in: CRAIDD_TEST_TS7=<folder holding a TypeScript 7 `tsc`>. Every project is a disposable copy.
// CRAIDD_TS_PROJECT=<a .cln>, CRAIDD_TS_FILE=src/App.tsx and CRAIDD_TS_HOVER=7:10 also measure a real project.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { launch, openSolution, switchToLabel } from "./lib/harness.mjs";
import { editorOf, F2, memory, ownProcesses, sleep } from "./lib/editor.mjs";
import { WebDriver } from "./lib/webdriver.mjs";

const TS7 = process.env.CRAIDD_TEST_TS7;
const options = { timeout: 170_000, skip: TS7 ? false : "set CRAIDD_TEST_TS7" };
const SERVER = /tsc --lsp --stdio/;

async function project(t, files, projects) {
  const root = await mkdtemp(join(tmpdir(), "cui-ts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const all = { ...files, "lab.cln": `[solution]\nname = "lab"\nversion = "1.0"\nprojects = [${Object.keys(projects).map((p) => `"${p}"`).join(", ")}]\n` };
  for (const [path, language] of Object.entries(projects)) all[path] = `[project]\nname = "${basename(path, ".craidd")}"\nlanguage = "${language}"\nroot = "."\n`;
  for (const [path, text] of Object.entries(all)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
  return { root, cln: join(root, "lab.cln"), write: (path, text) => writeFile(join(root, path), text) };
}
const start = async (t, name, { server = true, path = [] } = {}) => {
  const app = await launch(name, { environment: { PATH: [...path, ...(server ? [TS7] : []), process.env.PATH].join(":") } });
  t.after(() => app.close());
  return { app, ed: editorOf(app) };
};

const UTIL = `/** Adds two numbers. */\nexport function addNumbers(first: number, second: number): number {\n  return first + second;\n}\nexport interface Shape { size: number }\n`;
const body = (type, wrong) => `import { addNumbers } from "./util";\nconst total = addNumbers(1, 2);\nconst broken${type} = ${wrong};\ntotal.;\naddNumbers(1, );\n`;
const TS_FILES = {
  "tsconfig.json": `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler", "jsx": "preserve", "allowJs": true, "checkJs": true }, "include": ["src"] }\n`,
  "src/util.ts": UTIL,
  "src/one.ts": body(": string", "addNumbers(1, 2)"), "src/two.tsx": body(": string", "addNumbers(1, 2)"),
  "src/three.js": body("", `addNumbers("1", 2)`), "src/four.jsx": body("", `addNumbers("1", 2)`),
};
const TS_PROJECT = { "Plain.craidd": "typescript" };

/** The five features at the same places in every file. */
async function fiveFeatures(app, ed, file, { definition = "util.ts", hover = "2:18", signature = "5:15", complete = "4:7", member = /toFixed/, says = /addNumbers\(first: number, second: number\): number/ } = {}) {
  await app.waitFor("error markers", async () => ({ done: (await ed.squiggles()) > 0 }), 30_000, 50);
  await ed.goTo(hover);
  const hovered = await ed.hover();
  assert.match(hovered, says, `${file} hover`);
  assert.equal(hovered.split("---").length, 1, `${file}: one hover, not one per source`);
  await ed.goTo(signature);
  assert.match(await ed.signature(), says, `${file} signature help`);
  await ed.goTo(complete);
  const list = await ed.complete();
  await app.screenshot(`complete-${file}`);
  const names = list.map((label) => label.split(",")[0]);
  assert.match(names.join(" "), member, `${file} completion`);
  assert.equal(new Set(names).size, names.length, `${file}: no completion is offered twice: ${names}`);
  await ed.goTo(hover);
  await ed.define(definition);
}

for (const [first, second] of [["one.ts", "two.tsx"], ["three.js", "four.jsx"]]) {
  test(`TypeScript 7: the five features in ${first} and ${second}, from one source`, options, async (t) => {
    const lab = await project(t, TS_FILES, TS_PROJECT);
    const { app, ed } = await start(t, `ts-features-${first}`);
    await openSolution(app, lab.cln, "lab");
    await ed.watchWorkers();
    for (const file of [first, second]) {
      await ed.open("src", file);
      await ed.waitChip(/^typescript$/);
      await fiveFeatures(app, ed, file);
    }
    const problems = await ed.problems();
    const type = first === "one.ts" ? "2322" : "2345";
    assert.equal(problems.split(` · ${type}`).length - 1, 2, `each type error is listed once per file:\n${problems}`);
    assert.equal(await ed.monacoWorker(), false, "Monaco's own TypeScript worker never started beside the server");
    assert.equal((await ownProcesses(app, SERVER)).length, 1, "one server for .ts, .tsx, .js and .jsx");
  });
}

test("quick fixes stay in the file and undo in one step; a fix for another file is not offered (S4-7b)", options, async (t) => {
  const fixable = `import type { Shape } from "./util";\nclass Square implements Shape {}\nexport const made = new Square();\n`;
  const lab = await project(t, { ...TS_FILES, "src/fix.ts": fixable, "src/away.ts": `import { missing } from "./util";\nexport const x = missing();\n` }, TS_PROJECT);
  const { app, ed } = await start(t, "ts-fixes");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "fix.ts");
  await ed.waitChip(/^typescript$/);
  await ed.waitProblems((text) => /2420/.test(text), "the class error");
  const before = await ed.text();
  await ed.goTo("2:9");
  assert.ok((await ed.fixes()).some((f) => f.includes("Implement interface 'Shape'")));
  await app.screenshot("fixes");
  await app.wd.keys(WebDriver.KEYS.ENTER);
  await app.waitFor("the fix applied", async () => ({ done: /size: number/.test(await ed.text()) }), 5_000);
  await ed.waitProblems((text) => !/2420/.test(text), "the error is gone");
  await ed.focus();
  await app.wd.keys([WebDriver.KEYS.CONTROL, "z"]);
  await app.waitFor("one undo restores the file", async () => ({ done: (await ed.text()) === before }), 5_000);
  await ed.open("src", "away.ts");
  await ed.waitProblems((text) => /2305/.test(text), "the missing export");
  await ed.goTo("1:12");
  const offered = await ed.fixes().catch(() => []);
  assert.ok(!offered.some((f) => /missing.*util|util.*missing/.test(f)), `nothing that would edit util.ts: ${offered}`);
});

test("without a usable server Monaco answers and the chip says what is missing; a crash falls back and Restart recovers (S4-6)", options, async (t) => {
  const own = `export function area(size: number): number { return size; }\nconst wrong: string = area(2);\narea(3);\nimport { gone } from "./not-there";\n`;
  const lab = await project(t, { ...TS_FILES, "src/own.ts": own }, TS_PROJECT);
  const { app, ed } = await start(t, "ts-fallback");
  await openSolution(app, lab.cln, "lab");
  await ed.watchWorkers();
  await ed.open("src", "own.ts");
  await ed.waitChip(/^typescript$/);
  await ed.waitProblems((text) => /2322/.test(text) && /2307/.test(text), "the server's errors");
  await ed.drawn();
  assert.equal(await ed.squiggles(), 2, "the wrong type and the missing module");
  assert.equal(await ed.monacoWorker(), false);

  const [server] = await ownProcesses(app, SERVER);
  process.kill(server, "SIGKILL");
  await ed.waitChip(/crashed · limited to open files/, 10_000);
  await app.waitFor("Monaco's own markers", async () => ({ done: (await ed.squiggles()) === 1 }), 20_000, 50);
  assert.equal(await ed.monacoWorker(), true, "only now is Monaco's worker started");
  await ed.goTo("3:2");
  assert.match(await ed.hover(), /area\(size: number\): number/);
  await app.screenshot("fallback");
  await app.wd.click(await app.wd.find("//button[starts-with(@aria-label,'Restart ')]"));
  await ed.waitChip(/^typescript$/, 20_000);
  await app.waitFor("the server's markers only", async () => ({ done: (await ed.squiggles()) === 2 }), 20_000, 50);
  await sleep(1000);
  assert.equal(await ed.squiggles(), 2, "and Monaco's do not come back");
});

test("a TypeScript that is too old is named, with what to do, and Monaco still helps (S4-1, S4-6)", { ...options, skip: options.skip || (process.env.CRAIDD_TEST_OLD_TSC ? false : "set CRAIDD_TEST_OLD_TSC") }, async (t) => {
  const lab = await project(t, TS_FILES, TS_PROJECT);
  const { app, ed } = await start(t, "ts-old", { server: false });
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "util.ts");
  const chip = await ed.waitChip(/unavailable · limited to open files/);
  assert.match(chip.title, /needs 7 or later/);
  await ed.goTo("2:20");
  assert.match(await ed.hover(), /addNumbers\(first: number, second: number\): number/);
  // Rename is gone (S4-7a): Monaco offers the command only where something can rename.
  await ed.escape(); await ed.focus();
  await app.wd.keys("\uE031"); await sleep(300);
  await app.wd.keys(..."Rename Symbol"); await sleep(500);
  const commands = await app.wd.execute(`return [...document.querySelectorAll(".quick-input-list .monaco-list-row")].map((r) => r.innerText)`);
  assert.ok(!commands.some((c) => /^Rename Symbol/.test(c)), `no rename command: ${commands}`);
});

test("an auto-import adds its import with the name, undone in one step; missing packages are provisional until installed", options, async (t) => {
  const lab = await project(t, { ...TS_FILES, "package.json": `{ "name": "lab", "dependencies": { "tiny": "1.0.0" } }\n`,
    "src/auto.ts": `import { tiny } from "tiny";\nexport const n: number = tiny;\naddNum\n` }, TS_PROJECT);
  const { app, ed } = await start(t, "ts-auto-import");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "auto.ts");
  const chip = await ed.waitChip(/^typescript · provisional/);
  assert.match(chip.title, /Run npm install/);
  await ed.waitProblems((text) => /2307/.test(text) && /provisional/.test(text), "the missing package, marked provisional");
  await mkdir(join(lab.root, "node_modules/tiny"), { recursive: true });
  await lab.write("node_modules/tiny/package.json", `{ "name": "tiny", "version": "1.0.0", "types": "index.d.ts" }`);
  await lab.write("node_modules/tiny/index.d.ts", "export declare const tiny: number;\n");
  await lab.write("node_modules/.package-lock.json", "{}");
  await ed.waitChip(/^typescript$/, 10_000);
  await ed.waitProblems((text) => !/2307/.test(text) && !/provisional/.test(text), "the package is found and nothing is provisional", 10_000);

  const before = await ed.text();
  await ed.goTo("3:7");
  const list = await ed.complete();
  assert.match(list[0], /^addNumbers/);
  await app.wd.keys(WebDriver.KEYS.ENTER);
  await app.waitFor("the import and the name", async () => { const value = await ed.text(); return { done: /import \{ addNumbers \} from "\.\/util"/.test(value) && /^addNumbers$/m.test(value), value }; }, 5_000);
  await ed.focus();
  await app.wd.keys([WebDriver.KEYS.CONTROL, "z"]);
  await app.waitFor("one undo restores the file", async () => { const value = await ed.text(); return { done: value === before, value }; }, 5_000);
});

test("two windows on one solution share no server, and closing one leaves the other working (V-T2, V-T4)", options, async (t) => {
  const lab = await project(t, TS_FILES, TS_PROJECT);
  const { app, ed } = await start(t, "ts-windows");
  const labels = [];
  for (let n = 0; n < 2; n += 1) {
    labels.push(await openSolution(app, lab.cln, "lab"));
    await ed.open("src", "one.ts");
    await ed.waitChip(/^typescript$/);
    await ed.waitProblems((text) => /2322/.test(text), `window ${n + 1}'s errors`);
  }
  assert.equal((await ownProcesses(app, SERVER)).length, 2, "one server each");
  // An unsaved edit in the second window is the second window's alone.
  await ed.goTo("3:13");
  for (let n = 0; n < 8; n += 1) await app.wd.keys("\uE003");
  await ed.waitProblems((text) => !/2322/.test(text), "window 2 without the type error");
  await switchToLabel(app, labels[0]);
  assert.match(await ed.problems(), /2322/, "window 1 keeps its own");
  // Another program changes an unopened file: both servers hear of it.
  await lab.write("src/util.ts", UTIL.replace("second: number", "second: string"));
  for (const label of labels) { await switchToLabel(app, label); await ed.waitProblems((text) => /2345/.test(text), `${label} sees the change`, 10_000); }
  await app.wd.keys([WebDriver.KEYS.CONTROL, "s"]);
  await ed.waitProblems((text) => /2345/.test(text), "still there once saved");
  await sleep(500);
  await switchToLabel(app, labels[0]);
  await app.invoke("close_linked_window", { targetLabel: labels[1] });
  await app.waitFor("the closed window's server ends", async () => { const value = await ownProcesses(app, SERVER); return { done: value.length === 1, value }; }, 10_000);
  await ed.waitChip(/^typescript$/);
  await lab.write("src/util.ts", UTIL);
  await ed.waitProblems((text) => !/2345/.test(text), "the window left behind still follows the disk", 10_000);
  await ed.goTo("2:18");
  assert.match(await ed.hover(), /addNumbers/);
});

/** Window 2 opens `files`, is hidden, `change` runs, and it is shown again: a new page on the server it kept. */
async function hideAndShow(t, name, lab, files, chip, change = async () => {}) {
  const { app, ed } = await start(t, name);
  const labels = [];
  for (let n = 0; n < 2; n += 1) {
    labels.push(await openSolution(app, lab.cln, "lab"));
    for (const file of files) { await ed.open(...file); await ed.waitChip(chip, 60_000); }
    await ed.waitProblems((text) => !/not available yet|results pending/.test(text), "the first results", 60_000);
    await sleep(1000);
  }
  await switchToLabel(app, labels[0]);
  await app.invoke("set_linked_window_visible", { targetLabel: labels[1], visible: false });
  await sleep(1500);
  await change();
  await sleep(1000);
  await app.invoke("set_linked_window_visible", { targetLabel: labels[1], visible: true });
  await sleep(4000);
  await switchToLabel(app, labels[1]);
  await ed.waitChip(chip, 30_000);
  return { app, ed };
}

test("a file changed while its window was hidden: the server has the text on screen", options, async (t) => {
  const own = `import { addNumbers } from "./util";\nexport const total: number = addNumbers(1, 2);\n`;
  const lab = await project(t, { ...TS_FILES, "src/main.ts": own }, TS_PROJECT);
  const { app, ed } = await hideAndShow(t, "ts-hidden-changed", lab, [["src", "main.ts"]], /^typescript$/,
    () => lab.write("src/main.ts", `// one\n// two\n// three\n${own.replace(": number", ": string")}`));
  await ed.waitProblems((text) => /main\.ts:5:\d+ · 2322/.test(text), "the error at the line on screen", 15_000);
  await ed.goTo("5:33");
  assert.match(await ed.hover(), /addNumbers\(first: number, second: number\): number/);
  await ed.escape(); await ed.goTo("5:1");
  await app.wd.keys(..."export const more = 1;"); await app.wd.keys(WebDriver.KEYS.ENTER);
  await ed.waitProblems((text) => /main\.ts:6:\d+ · 2322/.test(text) && text.split(/main\.ts:\d/).length === 2, "typing moves the one error and adds none", 15_000);
  await app.screenshot("shown");
});

test("a file open before hiding and not clicked since follows the disk", options, async (t) => {
  const own = `import { addNumbers } from "./util";\nexport const total: number = addNumbers(1, 2);\n`;
  const lab = await project(t, { ...TS_FILES, "src/main.ts": own }, TS_PROJECT);
  const { app, ed } = await hideAndShow(t, "ts-hidden-other", lab, [["src", "util.ts"], ["src", "main.ts"]], /^typescript$/);
  await lab.write("src/util.ts", UTIL.replace("second: number", "second: string"));
  await ed.waitProblems((text) => /main\.ts:2:\d+ · 2345/.test(text), "the change to util.ts", 15_000);
  // Craidd reloads clean tabs when its window gets the focus; the tab then opens on the server with that text.
  await app.wd.execute(`window.dispatchEvent(new Event("focus"))`);
  await sleep(800);
  await ed.open("src", "util.ts");
  await app.waitFor("the new text", async () => ({ done: /second: string/.test(await ed.text()) }), 10_000);
  await sleep(1500);
  assert.match(await ed.problems(), /main\.ts:2:\d+ · 2345/, "and main.ts still has its error");
});

test("a quick fix after hiding and showing lands in the class, not in the lines above", options, async (t) => {
  const own = `import type { Shape } from "./util";\nclass Square implements Shape {}\nexport const made = new Square();\n`;
  const lab = await project(t, { ...TS_FILES, "src/fix.ts": own }, TS_PROJECT);
  const { app, ed } = await hideAndShow(t, "ts-hidden-fix", lab, [["src", "fix.ts"]], /^typescript$/,
    () => lab.write("src/fix.ts", `// one\n// two\n// three\n// four\n${own}`));
  await ed.goTo("2:4");
  assert.ok(!(await ed.fixes().catch(() => [])).some((f) => /Implement/.test(f)), "nothing is offered on the comment");
  await ed.escape();
  await ed.goTo("6:9");
  assert.ok((await ed.fixes()).some((f) => f.includes("Implement interface 'Shape'")));
  await app.wd.keys(WebDriver.KEYS.ENTER);
  await app.waitFor("the member inside the class", async () => { const value = await ed.text(); return { done: /class Square implements Shape \{\s*size: number;?\s*\}/.test(value) && value.startsWith("// one\n// two\n// three\n// four\nimport"), value }; }, 5_000);
  await app.screenshot("fixed");
});

for (const [language, chip, path, projects, extra, before, after, wanted] of [
  ["Rust", /^rust-analyzer$/, ["src", "main.rs"], { "Crate.craidd": "rust" }, { "Cargo.toml": `[package]\nname = "crate_one"\nversion = "0.1.0"\nedition = "2021"\n` },
    `fn add(a: i32, b: i32) -> i32 { a + b }\nfn main() {\n    let total: i32 = add(1, 2);\n    println!("{total}");\n}\n`, ["total: i32", "total: String"], /main\.rs:5:\d+ · E0308/],
  ["C++", /^clangd/, ["main.cpp"], { "Native.craidd": "cpp" }, { "compile_flags.txt": "-std=c++20\n" },
    `static int add(int a, int b) { return a + b; }\nint main() {\n    int total = add(1, 2);\n    return total != 0;\n}\n`, ["int total", "const char* total"], /main\.cpp:5/],
]) test(`${language}: a file changed while its window was hidden`, options, async (t) => {
  const lab = await project(t, { ...extra, [path.join("/")]: before }, projects);
  const { app, ed } = await hideAndShow(t, `hidden-${language}`, lab, [path], chip, () => lab.write(path.join("/"), `// one\n// two\n${before.replace(...after)}`));
  await app.screenshot("shown");
  await ed.waitProblems((text) => wanted.test(text), "the error at the line on screen", 20_000);
});

// ---- Rename (S4-7c) ----

const RENAME_FILES = {
  "tsconfig.json": TS_FILES["tsconfig.json"],
  "src/area.ts": `export function area(size: number): number {\n  return size;\n}\n`,
  "src/use.ts": `import { area } from "./area";\nexport const one = area(1);\nexport const both = { area };\n`,
  "src/view.tsx": `import { area } from "./area";\r\nexport const two = area(2);\r\n`,
  "src/plain.js": `import * as all from "./area";\nexport const three = all.area(3);\n`,
  "src/again.ts": `export { area } from "./area";\n`,
  "src/other.ts": `export const area = "not the same name";\n`,
};
const RENAMED = {
  "src/area.ts": RENAME_FILES["src/area.ts"].replace("area(", "zone("),
  "src/use.ts": `import { zone } from "./area";\nexport const one = zone(1);\nexport const both = { area: zone };\n`,
  "src/view.tsx": RENAME_FILES["src/view.tsx"].replaceAll("area }", "zone }").replace("area(2)", "zone(2)"),
  "src/plain.js": RENAME_FILES["src/plain.js"].replace("all.area", "all.zone"),
  "src/again.ts": `export { zone as area } from "./area";\n`,
  "src/other.ts": RENAME_FILES["src/other.ts"],
};
const onDisk = async (lab, files = RENAMED) => Object.fromEntries(await Promise.all(Object.keys(files).map(async (f) => [f, await readFile(join(lab.root, f), "utf8")])));
const originals = Object.fromEntries(Object.keys(RENAMED).map((f) => [f, RENAME_FILES[f]]));
const typeCheck = (root) => { try { return execFileSync(join(TS7, "tsc"), ["-p", root, "--noEmit"], { encoding: "utf8" }); } catch (error) { return error.stdout; } };
const save = (app) => app.wd.keys([WebDriver.KEYS.CONTROL, "s"]);
/** Show a file and save it: the key counts only once its tab is the one in front. */
const saveFile = async (app, ed, root, segments, wanted) => {
  await ed.open(...segments);
  await app.waitFor(`${segments.at(-1)} in front`, async () => { const value = await ed.uri(); return { done: Boolean(value?.endsWith(segments.join("/"))), value }; }, 5_000);
  await ed.focus(); await sleep(300); await save(app);
  await app.waitFor(`${segments.at(-1)} saved`, async () => ({ done: wanted.test(await readFile(join(root, ...segments), "utf8")) }), 5_000);
};

test("rename: checked name, list first, open files in the editor and the rest on disk, Undo and Revert (S4-7c)", options, async (t) => {
  const lab = await project(t, RENAME_FILES, TS_PROJECT);
  const { app, ed } = await start(t, "ts-rename");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "area.ts");
  await ed.open("src", "use.ts");
  await ed.waitChip(/^typescript$/);
  // Unsaved text is part of the project too.
  await ed.goTo("4:1");
  await app.wd.keys(..."export const four = area(4);");
  await ed.waitProblems((text) => /No problems/.test(text), "no errors to begin with");
  const typed = `${RENAME_FILES["src/use.ts"]}export const four = area(4);`;

  await ed.rename("2:20", "not valid", /is not a valid name/);
  await app.wd.keys([WebDriver.KEYS.CONTROL, "a"]); await app.wd.keys(..."class");
  await ed.waitRename(/"class" is a reserved word/);
  await app.wd.keys(WebDriver.KEYS.ENTER);
  await app.wd.keys([WebDriver.KEYS.CONTROL, "a"]); await app.wd.keys(..."zone"); await app.wd.keys(WebDriver.KEYS.ENTER);
  const list = await ed.waitRename(/Nothing has been changed yet/);
  await app.screenshot("preview");
  assert.match(list, /9 edits in 5 files/);
  for (const row of [/src\/again\.ts\s+1/, /src\/area\.ts\s+open\s+1/, /src\/plain\.js\s+1/, /src\/use\.ts\s+open\s+4/, /src\/view\.tsx\s+2/]) assert.match(list, row);
  assert.match(list, /again\.ts will still export it as "area"/);
  assert.match(list, /2 open files will be edited but not saved. 3 other files will be written to disk/);
  await ed.press("Cancel");
  await sleep(300);
  assert.equal(await ed.renaming(), "");
  assert.deepEqual(await onDisk(lab), originals, "cancelled: nothing on disk");
  assert.equal(await ed.text(), typed, "and nothing in the editor");

  await ed.rename("2:20", "zone");
  await ed.press("Rename");
  const said = await ed.waitRename(/Renamed area to zone: 9 edits in 5 files/);
  await app.screenshot("done");
  assert.match(said, /2 open files not saved yet/);
  assert.match(said, /3 files written to disk. Undo does not cover them; Revert does/);
  assert.equal(await ed.text(), `${RENAMED["src/use.ts"]}export const four = zone(4);`);
  assert.deepEqual(await onDisk(lab), { ...RENAMED, "src/area.ts": originals["src/area.ts"], "src/use.ts": originals["src/use.ts"] }, "open files are not saved for the user");
  await sleep(1000);
  await ed.waitProblems((text) => /No problems/.test(text), "the server has the new names everywhere");
  await ed.goTo("2:20");
  assert.match(await ed.hover(), /zone\(size: number\): number/);

  // Undo is one step in this file; Revert then puts back everything else.
  await ed.escape(); await ed.focus();
  await app.wd.keys([WebDriver.KEYS.CONTROL, "z"]);
  await app.waitFor("one undo", async () => ({ done: (await ed.text()) === typed }), 5_000);
  await ed.press("Revert rename");
  await app.waitFor("the panel gone", async () => ({ done: (await ed.renaming()) === "", value: await ed.renaming() }), 5_000);
  assert.deepEqual(await onDisk(lab), originals);
  await ed.open("src", "area.ts");
  assert.equal(await ed.text(), RENAME_FILES["src/area.ts"]);
  await sleep(1000);
  await ed.waitProblems((text) => /No problems/.test(text), "no errors after Revert");

  // From the declaration this time, saved, and checked by the compiler.
  await ed.rename("1:18", "zone");
  await ed.press("Rename");
  await ed.waitRename(/Renamed area to zone/);
  await ed.press("Dismiss");
  await saveFile(app, ed, lab.root, ["src", "area.ts"], /zone/);
  await saveFile(app, ed, lab.root, ["src", "use.ts"], /four = zone/);
  assert.deepEqual(await onDisk(lab), { ...RENAMED, "src/use.ts": `${RENAMED["src/use.ts"]}export const four = zone(4);` });
  assert.equal(typeCheck(lab.root), "");
  await ed.waitProblems((text) => /No problems/.test(text), "no errors once saved");
});

test("rename: CommonJS exports give working code or a reason, and Revert says it does not save", options, async (t) => {
  const files = { "tsconfig.json": RENAME_FILES["tsconfig.json"],
    "src/lib.cjs": "function area(n = 1) { return n * 3; }\nmodule.exports = { area };\n", "src/use.cjs": `const lib = require("./lib.cjs");\nlib.area(2);\n`,
    "src/old.cjs": "function twice(n = 1) { return n * 2; }\nexports.twice = twice;\n", "src/last.cjs": `const old = require("./old.cjs");\nold.twice(2);\n`,
    "src/laid.cjs": "exports\n  .quad = (n = 1) => n * 4;\nexports.five /* the main one */ = (n = 1) => n * 5;\nexports.six\n  = (n = 1) => n * 6;\n" };
  const lab = await project(t, files, TS_PROJECT);
  const { app, ed } = await start(t, "ts-rename-cjs");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "use.cjs");
  await ed.waitChip(/^typescript$/);
  await ed.rename("2:5", "zone");
  await ed.press("Rename");
  const said = await ed.waitRename(/Renamed area to zone: 2 edits in 2 files/);
  await app.screenshot("done");
  await saveFile(app, ed, lab.root, ["src", "use.cjs"], /zone/);
  assert.equal(await readFile(join(lab.root, "src/lib.cjs"), "utf8"), "function area(n = 1) { return n * 3; }\nmodule.exports = { zone: area };\n");
  assert.equal(typeCheck(lab.root), "");
  assert.equal(execFileSync("node", ["-p", "require('./lib.cjs').zone(2)"], { cwd: join(lab.root, "src"), encoding: "utf8" }), "6\n");
  assert.match(said, /Revert puts it back in the editor and does not save/);
  await ed.press("Dismiss");
  await ed.open("src", "last.cjs");
  await ed.waitChip(/^typescript$/); await sleep(1000);              // or F2 comes before the server has the file
  await ed.rename("2:5", "double", /would break this use/);
  await ed.escape();
  await ed.open("src", "old.cjs");
  await ed.waitChip(/^typescript$/); await sleep(1000);              // or F2 comes before the server has the file
  await ed.rename("2:9", "double", /exported with "exports\.twice = …" in old\.cjs/);
  await ed.press("Cancel");
  await ed.rename("1:10", "double", /2 edits in 1 file/);
  await ed.press("Cancel");
  await ed.open("src", "laid.cjs");
  await ed.waitChip(/^typescript$/); await sleep(1000);
  for (const [at, name] of [["2:4", "quad"], ["3:9", "five"], ["4:9", "six"]]) {
    await ed.rename(at, "other", new RegExp(`exported with "exports\\.${name} = …" in laid\\.cjs`));
    await ed.press("Cancel");
  }
});

test("a byte-order mark survives typing, leaving the tab, rename and Revert, and line 1 keeps its columns", options, async (t) => {
  const MARK = "\uFEFF", lib = "export const area = 1; export const other = area;\n", use = `import { area } from "./lib";\nexport const two = area;\n`;
  const lab = await project(t, { "tsconfig.json": RENAME_FILES["tsconfig.json"], "src/lib.ts": MARK + lib, "src/use.ts": MARK + use, "src/none.ts": "export {};\n", "note.txt": MARK + "one\ntwo\n" }, TS_PROJECT);
  const { app, ed } = await start(t, "ts-mark");
  const disk = (file) => readFile(join(lab.root, file), "utf8");
  const wait = (file, text) => app.waitFor(`${file} saved`, async () => { const value = await disk(file); return { done: value === text, value: JSON.stringify(value) }; }, 5_000);
  const typeAtStart = async () => { await ed.goTo("1:1"); await app.wd.keys("x"); await sleep(300); await save(app); };
  await openSolution(app, lab.cln, "lab");
  await ed.open("note.txt");                                          // the first file of the window, never left
  await typeAtStart();
  await wait("note.txt", `${MARK}xone\ntwo\n`);
  await ed.open("src", "lib.ts");
  await ed.waitChip(/^typescript$/);
  await ed.open("note.txt");                                          // left and shown again
  await typeAtStart();
  await wait("note.txt", `${MARK}xxone\ntwo\n`);

  await ed.open("src", "lib.ts");                                     // also shown again: line 1 must not have moved
  await ed.goTo("1:14");
  assert.match(await ed.hover(), /const area: 1/);
  await ed.escape();
  await ed.rename("1:14", "zone");
  await ed.press("Rename");
  await ed.waitRename(/Renamed area to zone: 4 edits in 2 files/);
  await sleep(300); await ed.focus(); await save(app);
  await wait("src/lib.ts", MARK + lib.replaceAll("area", "zone"));
  assert.equal(await disk("src/use.ts"), MARK + use.replaceAll("area", "zone"));
  await ed.press("Revert rename");
  await app.waitFor("the panel gone", async () => ({ done: (await ed.renaming()) === "" }), 5_000);
  await ed.focus(); await sleep(300); await save(app);
  await wait("src/lib.ts", MARK + lib);
  assert.equal(await disk("src/use.ts"), MARK + use);
  await ed.open("src", "none.ts");
  await typeAtStart();
  await wait("src/none.ts", "xexport {};\n");
});

test("rename: a write that fails puts everything back, and a change behind the list is shown before anything is written", options, async (t) => {
  const lab = await project(t, RENAME_FILES, TS_PROJECT);
  const { app, ed } = await start(t, "ts-rename-fails");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "use.ts");
  await ed.waitChip(/^typescript$/);
  await ed.rename("2:20", "zone");
  await lab.write("src/plain.js", `// another program\n${RENAME_FILES["src/plain.js"]}all.area(5);\n`);
  await sleep(1000);
  await ed.press("Rename");
  const again = await ed.waitRename(/The project changed while you were looking/);
  assert.match(again, /src\/plain\.js\s+2/, "the new list");
  assert.equal(await ed.text(), RENAME_FILES["src/use.ts"].trimEnd() + "\n");
  assert.equal(await readFile(join(lab.root, "src/area.ts"), "utf8"), RENAME_FILES["src/area.ts"]);
  // The file changes at the last moment, after the second look: only the write itself can notice.
  const now = await onDisk(lab);
  await app.wd.execute(`const real = window.fetch; window.fetch = async (url, init) => {
    if (String(url).includes("lsp_rename_write")) { for (let n = 0; n < 40 && !/zone/.test(document.querySelector(".monaco-editor .view-lines").innerText); n += 1) await new Promise((r) => setTimeout(r, 50)); // until painted
      window.__atWrite = document.querySelector(".monaco-editor .view-lines").innerText;
      await window.__TAURI_INTERNALS__.invoke("overwrite_file", { path: ${JSON.stringify(join(lab.root, "src/view.tsx"))}, content: "// theirs\\n" }); }
    return real(url, init); };`);
  await ed.press("Rename");
  const why = await ed.waitRename(/view\.tsx has changed\. No file was written/);
  await app.screenshot("refused");
  assert.match(await app.wd.execute("return window.__atWrite;"), /zone/, "the open file had been edited by then");
  assert.ok(!/still have the new name/.test(why));
  assert.equal(await ed.text(), RENAME_FILES["src/use.ts"]);
  assert.deepEqual(await onDisk(lab), { ...now, "src/view.tsx": "// theirs\n" });
});

test("rename: refused by name when a file is read-only, unsaved in another window or outside; a hidden window starts afresh", options, async (t) => {
  const outside = await mkdtemp(join(tmpdir(), "cui-shared-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "far.ts"), `export function far() { return 1; }\n`);
  const lab = await project(t, { ...RENAME_FILES, "src/far.ts": `import { far } from "${join(outside, "far")}";\nexport const x = far();\n`,
    "src/lib.ts": `import { dep, pub } from "dep";\nexport const y = dep();\nexport const z = pub();\n`,
    "node_modules/dep/index.d.ts": `export declare function dep(): number;\ndeclare function inner(): number;\nexport { inner as pub };\n` }, TS_PROJECT);
  const { app, ed } = await start(t, "ts-rename-refused");
  const labels = [];
  /** Keys reach only the window in front. */
  const front = async (label) => { await app.invoke("focus_linked_window", { targetLabel: label }); await switchToLabel(app, label); await sleep(700); };
  for (const file of ["view.tsx", "use.ts"]) {
    labels.push(await openSolution(app, lab.cln, "lab"));
    await ed.open("src", file);
    await ed.waitChip(/^typescript$/);
  }
  await chmod(join(lab.root, "src/plain.js"), 0o444);
  await ed.rename("2:20", "zone", /plain\.js is read-only/);
  await ed.press("Cancel");
  await chmod(join(lab.root, "src/plain.js"), 0o644);

  await front(labels[0]);
  await ed.goTo("3:1"); await app.wd.keys(..."// mine");
  await app.waitFor("the unsaved text", async () => ({ done: /mine/.test(await ed.text()), value: await ed.text() }), 5_000);
  await sleep(1500);
  await front(labels[1]);
  await ed.rename("2:20", "zone", /view\.tsx has unsaved changes in window CS\d/);
  await app.screenshot("other-window");
  await ed.press("Cancel");
  assert.deepEqual(await onDisk(lab), originals);
  await front(labels[0]); await save(app); await sleep(1000);

  // A name declared outside, or in an installed package, is refused.
  await front(labels[1]);
  await ed.open("src", "far.ts");
  await ed.waitChip(/^typescript$/);
  await sleep(1000);
  await ed.rename("2:18", "near", /far\.ts is outside the solution/);
  await ed.press("Cancel");
  await ed.open("src", "lib.ts");
  await ed.waitChip(/^typescript$/);
  await sleep(1000);
  await ed.rename("2:18", "near", /index\.d\.ts is in node_modules, which holds installed/);
  await ed.press("Cancel");
  await ed.rename("3:18", "near", /"pub" is not declared in the solution's own code: .*is in node_modules, which holds installed/);
  await ed.press("Cancel");
  await ed.open("src", "use.ts");
  await sleep(1000);
  await ed.rename("2:20", "zone");
  // Hidden with its list on screen, and shown: a new page, where the old list and its ticket are gone.
  await switchToLabel(app, labels[0]);
  await app.invoke("set_linked_window_visible", { targetLabel: labels[1], visible: false });
  await sleep(1500);
  await lab.write("src/use.ts", `// moved\n${RENAME_FILES["src/use.ts"]}`);
  await app.invoke("set_linked_window_visible", { targetLabel: labels[1], visible: true });
  await sleep(4000);
  await switchToLabel(app, labels[1]);
  assert.equal(await ed.renaming(), "");
  await assert.rejects(app.invoke("lsp_rename_write", { ticket: 1, revert: false }), /no longer current/);
  // use.ts is a tab nobody has clicked in this page; its text is still found and edited.
  await ed.open("src", "area.ts");
  await ed.waitChip(/^typescript$/);
  const fresh = await ed.rename("1:18", "zone");
  assert.match(fresh, /src\/use\.ts\s+open\s+3/);
  await ed.press("Rename");
  await ed.waitRename(/Renamed area to zone/);
  await ed.open("src", "use.ts");
  assert.equal(await ed.text(), `// moved\n${RENAMED["src/use.ts"]}`);
  await sleep(1000);
  await ed.waitProblems((text) => /No problems/.test(text), "the server agrees");
  assert.match(await readFile(join(lab.root, "src/view.tsx"), "utf8"), /zone\(2\)[\s\S]*mine/);
  assert.equal(await readFile(join(outside, "far.ts"), "utf8"), `export function far() { return 1; }\n`);
});

test("rename: F2 just after opening a file waits for its server instead of refusing", options, async (t) => {
  const lab = await project(t, RENAME_FILES, TS_PROJECT);
  const { app, ed } = await start(t, "ts-rename-early");
  await openSolution(app, lab.cln, "lab");
  // The first file starts the server; the next ones find it running. Craidd leaves each alone for 1.5 s first.
  const waits = {};
  for (const [name, at] of [["area.ts", "1:17"], ["use.ts", "2:20"], ["view.tsx", "2:20"]]) {
    await ed.open("src", name);
    const opened = Date.now();
    await ed.goTo(at);
    await app.wd.keys(F2);
    const pressed = Date.now() - opened;
    const said = await ed.waitRename(/^Rename (area|is not available)/);
    if (name === "area.ts") await app.screenshot("first");
    waits[name] = { pressedAfterMs: pressed, answeredAfterMs: Date.now() - opened };
    assert.match(said, /^Rename area/, `${name}: ${said}`);
    assert.ok(pressed < 1400, `the key came before Craidd would have attached the file by itself: ${pressed} ms`);
    await ed.escape();
    await app.waitFor("the dialog closed", async () => ({ done: (await ed.renaming()) === "" }), 3_000, 30);
  }
  console.log(`# ${JSON.stringify(waits)}`);
  // It is the ordinary dialog: the rename works from here.
  await ed.rename("2:20", "zone");
});

test("rename: F2 with a slow server says it is waiting; typing changes nothing and Escape gives up", options, async (t) => {
  const lab = await project(t, RENAME_FILES, TS_PROJECT);
  const slow = await mkdtemp(join(tmpdir(), "cui-slow-"));
  t.after(() => rm(slow, { recursive: true, force: true }));
  await writeFile(join(slow, "tsc"), `#!/bin/sh\n[ "$1" = --lsp ] && sleep 4\nexec '${join(TS7, "tsc")}' "$@"\n`);
  await chmod(join(slow, "tsc"), 0o755);
  const { app, ed } = await start(t, "ts-rename-slow", { path: [slow] });
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "area.ts");
  await ed.goTo("1:17");
  await app.wd.keys(F2);
  await ed.waitRename(/^Rename\n+Waiting for the language server to read this file/, 2_000);
  await app.wd.keys(..."zone"); await app.wd.keys(WebDriver.KEYS.ENTER);
  assert.match(await ed.renaming(), /Waiting for the language server/, "a name typed too soon does not close it");
  await app.screenshot("waiting");
  await ed.escape();
  await app.waitFor("the dialog closed", async () => ({ done: (await ed.renaming()) === "" }), 3_000, 30);
  await ed.waitChip(/^typescript$/);
  await sleep(1000);
  assert.equal(await ed.renaming(), "", "nothing opens later");
  assert.equal(await ed.text(), RENAME_FILES["src/area.ts"], "and nothing was typed into the file");
  await ed.rename("1:17", "zone");
});

test("rename: without a server it says why; Rust and C++ have none", options, async (t) => {
  const lab = await project(t, { ...RENAME_FILES, "zrs/Cargo.toml": `[package]\nname = "crate_one"\nversion = "0.1.0"\nedition = "2021"\n`, "zrs/src/main.rs": `fn area() {}\nfn main() { area(); }\n`,
    "cc/compile_flags.txt": "-std=c++20\n", "cc/main.cpp": `static void area() {}\nint main() { area(); }\n` }, { "zrs/Crate.craidd": "rust", "cc/Native.craidd": "cpp", ...TS_PROJECT });
  const { app, ed } = await start(t, "ts-rename-none");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "use.ts");
  await ed.waitChip(/^typescript$/);
  process.kill((await ownProcesses(app, SERVER))[0], "SIGKILL");
  await ed.waitChip(/crashed/, 10_000);
  await ed.goTo("2:20"); await app.wd.keys(F2);
  assert.match(await ed.waitRename(/not available/), /needs the TypeScript language server.*It has stopped/s);
  await app.screenshot("no-server");
  await ed.press("Close");
  for (const [file, chip] of [[["zrs", "src", "main.rs"], /^rust-analyzer$/], [["cc", "main.cpp"], /^clangd/]]) {
    await ed.open(...file);
    await ed.waitChip(chip, 60_000);
    await sleep(1000);
    await ed.goTo("2:14"); await app.wd.keys(F2);
    await sleep(700);
    assert.equal(await ed.renaming(), "", file.at(-1));
    assert.equal(await app.wd.execute(`return [...document.querySelectorAll(".rename-box, .rename-input")].filter((e) => e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== "hidden").length;`), 0, "nor Monaco's own");
    const reply = await app.wd.execute("return document.querySelector('.monaco-editor[data-uri]').dataset.uri;");
    for (let session = 1; session < 5; session += 1) {
      const answer = await app.invoke("lsp_rename", { session, uri: reply, line: 1, character: 14, oldName: "area", newName: "zone", tabs: [] }).catch((error) => String(error));
      assert.ok(typeof answer === "string" || ["disabled", "notSynced"].includes(answer.kind), JSON.stringify(answer));
    }
  }
});

test("rename across a real project, with a type check before and after", { ...options, skip: options.skip || (process.env.CRAIDD_TS_RENAME ? false : "set CRAIDD_TS_RENAME to a disposable .cln") }, async (t) => {
  const cln = process.env.CRAIDD_TS_RENAME;
  const git = (...args) => execFileSync("git", ["-C", dirname(cln), ...args], { encoding: "utf8" });
  assert.ok(cln.startsWith("/tmp/"), "only ever a scratch copy");
  const before = typeCheck(dirname(cln));
  const { app, ed } = await start(t, "ts-rename-real");
  await openSolution(app, cln, "real");
  await ed.open("src", "App.tsx");
  await ed.waitChip(/^typescript$/);
  await ed.open("src", "store", "solutionStore.ts");
  await ed.waitChip(/^typescript$/);
  await sleep(3000);
  const line = (await readFile(join(dirname(cln), "src/store/solutionStore.ts"), "utf8")).split("\n").findIndex((l) => l.startsWith("export const useSolution")) + 1;
  let began = Date.now();
  const list = await ed.rename(`${line}:16`, "useOpenSolution");
  const previewMs = Date.now() - began;
  await app.screenshot("preview");
  began = Date.now();
  await ed.press("Rename");
  const said = await ed.waitRename(/Renamed useSolution/, 60_000);
  const applyMs = Date.now() - began;
  await app.screenshot("done");
  await saveFile(app, ed, dirname(cln), ["src", "store", "solutionStore.ts"], /const useOpenSolution/);
  await saveFile(app, ed, dirname(cln), ["src", "App.tsx"], /useOpenSolution/);
  const changed = git("diff", "--numstat").trim().split("\n");
  const after = typeCheck(dirname(cln));
  console.log(`# ${JSON.stringify({ list: /\d+ edits in \d+ files/.exec(list)[0], said: said.split("\n").slice(0, 3), previewMs, applyMs, filesChanged: changed.length, errorsBefore: before.split("\n").length - 1, errorsAfter: after.split("\n").length - 1 })}`);
  assert.equal(after.replaceAll("useOpenSolution", "useSolution"), before);
  // `const { useSolution } = await import(…)` rightly keeps its local name: `{ useOpenSolution: useSolution }`.
  assert.equal(git("status", "--porcelain").split("\n").filter((l) => l && !l.startsWith(" M")).length, 0, "no file added, removed or left behind");
  assert.equal(git("diff").split("\n").filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.replace("useOpenSolution: useSolution", "useSolution").replaceAll("useOpenSolution", "useSolution").slice(1)).join("\n"),
    git("diff").split("\n").filter((l) => /^-(?!--)/.test(l)).map((l) => l.slice(1)).join("\n"), "only the name changed");
  await ed.press("Revert rename");
  await app.waitFor("reverted", async () => ({ done: (await ed.renaming()) === "", value: await ed.renaming() }), 30_000);
  await saveFile(app, ed, dirname(cln), ["src", "App.tsx"], /useSolution/);
  await saveFile(app, ed, dirname(cln), ["src", "store", "solutionStore.ts"], /const useSolution/);
  assert.equal(git("status", "--porcelain"), "", "and Revert puts every file back");
});

test("a tsc inside the solution is never run, and one outside is still found (S4-4)", options, async (t) => {
  const lab = await project(t, TS_FILES, TS_PROJECT);
  const outside = await mkdtemp(join(tmpdir(), "cui-links-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const log = join(outside, "ran");
  for (const file of ["tools/bin/tsc", "tools/bin/node", "node_modules/typescript/bin/tsc"]) {
    await mkdir(dirname(join(lab.root, file)), { recursive: true });
    await lab.write(file, `#!/bin/sh\necho "${file} $*" >> '${log}'\necho 'Version 7.1.2'\n`);
    await chmod(join(lab.root, file), 0o755);
  }
  await symlink(join(lab.root, "tools/bin/tsc"), join(outside, "tsc"));
  const inside = [join(lab.root, "tools/bin"), join(lab.root, "node_modules/typescript/bin"), outside];
  const ran = () => readFile(log, "utf8").catch(() => "");

  await t.test("only inside: refused with the reason", async (t) => {
    const { app, ed } = await start(t, "ts-inside-only", { server: false, path: inside });
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "util.ts");
    const chip = await ed.waitChip(/unavailable · limited to open files/);
    assert.match(chip.title, process.env.CRAIDD_TEST_OLD_TSC ? /inside the open solution|needs 7 or later/ : /inside the open solution/);
    for (const file of [join(lab.root, "tools/bin/tsc"), join(outside, "tsc")]) {
      await assert.rejects(app.invoke("set_tool_default", { language: "typescript", role: "language_server", path: file }), /inside the open solution/);
    }
    await app.invoke("scan_toolchain", { language: "typescript" });
    assert.equal(await ran(), "", "nothing inside was run");
  });
  await t.test("found before the solution opened, then not used", async (t) => {
    const { app, ed } = await start(t, "ts-inside-reused", { path: inside });
    await app.invoke("scan_toolchain", { language: "typescript" });
    const before = await ran();
    assert.notEqual(before, "", "no solution was open yet, so it was an ordinary tool");
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "util.ts");
    await ed.waitChip(/^typescript$/);
    await sleep(1000);
    assert.equal(await ran(), before, "nothing inside was run once the solution was open");
    assert.equal((await ownProcesses(app, SERVER)).length, 1);
  });
});

test("baseUrl is explained before the project's TypeScript is installed, and again after", options, async (t) => {
  const tsconfig = TS_FILES["tsconfig.json"].replace(`"strict"`, `"baseUrl": "./src", "strict"`);
  const lab = await project(t, { "tsconfig.json": tsconfig, "package.json": `{ "name": "lab" }\n`, "src/util.ts": UTIL, "src/use.ts": `import { addNumbers } from "util";\nexport const n = addNumbers(1, 2);\n` }, TS_PROJECT);
  const { app, ed } = await start(t, "ts-baseurl");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "use.ts");
  const says = (what, wanted) => app.waitFor(what, async () => { const value = (await ed.chip())?.title ?? ""; return { done: wanted.test(value), value }; }, 15_000);
  const unknown = await says("no claim about the build", /ignores this project's baseUrl/);
  assert.match(unknown, /If your build uses an older TypeScript/);
  assert.doesNotMatch(unknown, /not affected/);
  await lab.write("package.json", `{ "name": "lab", "devDependencies": { "typescript": "~5.8.3" } }\n`);
  assert.doesNotMatch(await says("the range asked for", /package\.json asks for TypeScript ~5\.8\.3, so your build is not affected/), /If your build uses/);
  await app.screenshot("asked");
  await mkdir(join(lab.root, "node_modules/typescript"), { recursive: true });
  await lab.write("node_modules/typescript/package.json", `{ "name": "typescript", "version": "5.8.3" }`);
  await lab.write("node_modules/.package-lock.json", "{}");
  const after = await says("the installed version, with no restart", /This project builds with 5\.8\.3/);
  assert.match(after, /Your build is not affected/);
  assert.doesNotMatch(after, /asks for/);
  await ed.waitProblems((text) => /5102/.test(text) && /Your build is not affected/.test(text) && !/asks for/.test(text), "the error's own text follows");
});

test("a missing `reference types` package is an error only from a server", options, async (t) => {
  const lab = await project(t, { ...TS_FILES, "src/vite-env.d.ts": `/// <reference types="vite/client" />\n`, "src/own.ts": "const wrong: string = 1;\n" }, TS_PROJECT);
  const { app, ed } = await start(t, "ts-reference");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "vite-env.d.ts");
  await ed.waitChip(/^typescript$/);
  await ed.waitProblems((text) => /2688/.test(text), "the server's real error");
  const [server] = await ownProcesses(app, SERVER);
  process.kill(server, "SIGKILL");
  await ed.waitChip(/crashed · limited to open files/, 10_000);
  await ed.open("src", "own.ts");
  await app.waitFor("Monaco checks this file", async () => ({ done: (await ed.squiggles()) === 1 }), 20_000, 50);
  await ed.open("src", "vite-env.d.ts");
  await sleep(2000);
  assert.equal(await ed.squiggles(), 0, "no false error without a server");
});

test("Problems follows a change that affects an open file behind another tab, both ways", options, async (t) => {
  const lab = await project(t, RENAME_FILES, TS_PROJECT);
  const { app, ed } = await start(t, "ts-hidden-tab");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "use.ts");
  await ed.waitChip(/^typescript$/);
  await ed.waitProblems((text) => /No problems/.test(text), "nothing wrong yet");
  await ed.open("src", "area.ts");
  await sleep(1500);
  // Only area.ts is typed in. use.ts stays behind it the whole time.
  await ed.goTo("1:17"); await app.wd.keys("x");
  const broke = Date.now();
  await ed.waitProblems((text) => /no exported member[^]*use\.ts:1:10/.test(text), "the error in the tab behind", 8_000);
  const shownAfterMs = Date.now() - broke;
  await ed.goTo("1:17"); await app.wd.keys("\uE017"); // Delete
  const mended = Date.now();
  await ed.waitProblems((text) => /No problems/.test(text), "and gone again", 8_000);
  console.log(`# ${JSON.stringify({ shownAfterMs, goneAfterMs: Date.now() - mended })}`);
  assert.match(await ed.uri(), /area\.ts$/, "use.ts was never brought to the front");
});

for (const how of ["a Git switch", "a write by another program"]) test(`Problems follows ${how} that affects an open file behind another tab, both ways`, options, async (t) => {
  const lab = await project(t, RENAME_FILES, TS_PROJECT);
  const good = RENAME_FILES["src/area.ts"], bad = good.replace("area(", "zone(");
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", lab.root, ...args]);
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "main");
  git("switch", "-qc", "other"); await lab.write("src/area.ts", bad); git("commit", "-qam", "other"); git("switch", "-q", "main");
  const change = (broken) => (how === "a Git switch" ? git("switch", "-q", broken ? "other" : "main") : lab.write("src/area.ts", broken ? bad : good));
  const { app, ed } = await start(t, "ts-hidden-refresh");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "use.ts");
  await ed.waitChip(/^typescript$/);
  await ed.waitProblems((text) => /No problems/.test(text), "nothing wrong yet");
  await ed.open("src", "other.ts");
  await sleep(1500);
  // area.ts is never opened, and use.ts stays behind other.ts the whole time.
  let at = Date.now();
  await change(true);
  await ed.waitProblems((text) => /no exported member[^]*use\.ts:1:10/.test(text), "the error in the tab behind", 8_000);
  const shownAfterMs = Date.now() - at;
  at = Date.now();
  await change(false);
  await ed.waitProblems((text) => /No problems/.test(text), "and gone again", 8_000);
  console.log(`# ${JSON.stringify({ how, shownAfterMs, goneAfterMs: Date.now() - at })}`);
  assert.match(await ed.uri(), /other\.ts$/, "use.ts was never brought to the front");
});

test("a Git switch in Craidd's own terminal reaches the server while the window keeps focus (V-T4)", options, async (t) => {
  const lab = await project(t, { ...TS_FILES, "src/one.ts": `import { addNumbers } from "./util";\nexport const total: number = addNumbers(1, 2);\n` }, TS_PROJECT);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", lab.root, ...args]);
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "main");
  git("switch", "-qc", "other"); await lab.write("src/util.ts", UTIL.replace("): number {\n  return first + second", "): string {\n  return String(first + second)")); git("commit", "-qam", "other");
  git("switch", "-q", "main");
  const { app, ed } = await start(t, "ts-terminal");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "one.ts");
  await ed.waitChip(/^typescript$/);
  await sleep(1000);
  assert.equal(await ed.squiggles(), 0);
  await ed.tab("Terminal");
  await app.waitFor("a shell", async () => ({ done: await app.wd.execute(`return !!document.querySelector("[data-session] textarea")`) }), 15_000);
  await sleep(800);
  await app.wd.execute(`document.querySelector("[data-session] textarea").focus()`);
  await app.wd.keys(..."git switch -q other");
  const began = Date.now();
  await app.wd.keys(WebDriver.KEYS.ENTER);
  await app.waitFor("the new error", async () => ({ done: (await ed.squiggles()) === 1 }), 15_000, 30);
  app.record("git-switch", { shownAfterMs: Date.now() - began });
  console.log(`# Git switch shown after ${Date.now() - began} ms`);
  await app.screenshot("after-switch");
});

test("a project over the folder limit says so and checks after a terminal command (V-T4)", options, async (t) => {
  const lab = await project(t, { ...TS_FILES, "src/one.ts": `import { addNumbers } from "./util";\nexport const total: number = addNumbers(1, 2);\n` }, TS_PROJECT);
  for (let a = 0; a < 91; a += 1) for (let b = 0; b < 91; b += 1) await mkdir(join(lab.root, `src/data/d${a}/e${b}`), { recursive: true });
  const { app, ed } = await start(t, "ts-limit");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "one.ts");
  await ed.waitChip(/^typescript$/);
  const chip = await app.waitFor("the limit on the chip", async () => { const value = await ed.chip(); return { done: /File watching: limited/.test(value.title), value }; }, 20_000);
  assert.match(chip.title, /8192 folders/);
  // The server must have read the old version first.
  await ed.waitProblems((text) => !/not available yet|results pending/.test(text), "the first results");
  await ed.drawn();
  assert.equal(await ed.squiggles(), 0);
  await lab.write("src/util.ts", UTIL.replace("): number {\n  return first + second", "): string {\n  return String(first + second)"));
  await sleep(2500);
  assert.equal(await ed.squiggles(), 0, "nothing has asked for a check yet");
  await app.wd.execute(`window.dispatchEvent(new Event("focus"))`);
  await app.waitFor("the change after a check", async () => ({ done: (await ed.squiggles()) === 1 }), 15_000, 50);
});

test("Rust and C++ still work beside it, and stop cleanly (V-T5)", options, async (t) => {
  const rust = `fn add_numbers(first: i32, second: i32) -> i32 { first + second }\nfn main() {\n    let total = add_numbers(1, 2);\n    let broken: String = add_numbers(1, 2);\n    println!("{total}{broken}");\n    let mut s = String::new(); s.;\n}\n`;
  const cpp = `struct Box { int width; int height; };\nstatic int add_numbers(int first, int second) { return first + second; }\nint main() {\n    int total = add_numbers(1, 2);\n    const char* broken = add_numbers(1, 2);\n    Box b{}; b.;\n    return total;\n}\n`;
  const lab = await project(t, { "rs/Cargo.toml": `[package]\nname = "crate_one"\nversion = "0.1.0"\nedition = "2021"\n`, "rs/src/main.rs": rust, "cc/compile_flags.txt": "-std=c++20\n", "cc/main.cpp": cpp },
    { "rs/Crate.craidd": "rust", "cc/Native.craidd": "cpp" });
  const { app, ed } = await start(t, "rust-cpp");
  await openSolution(app, lab.cln, "lab");
  await ed.open("rs", "src", "main.rs");
  await ed.waitChip(/^rust-analyzer$/, 60_000);
  await fiveFeatures(app, ed, "main.rs", { hover: "3:20", signature: "3:29", complete: "6:34", definition: "main.rs", member: /split_off/, says: /add_numbers\(first: i32, second: i32\)/ });
  await ed.open("cc", "main.cpp");
  await ed.waitChip(/^clangd/, 30_000);
  await fiveFeatures(app, ed, "main.cpp", { hover: "4:20", signature: "4:29", complete: "6:16", definition: "main.cpp", member: /width/, says: /add_numbers\(int first, int second\)|function add_numbers/ });
  await app.screenshot("cpp");
  for (const [pattern, name] of [[/bin\/clangd/, "clangd"], [/rust-analyzer$|rust-analyzer $/, "rust-analyzer"]]) {
    assert.equal((await ownProcesses(app, pattern)).length >= 1, true, name);
  }
  await app.invoke("lsp_close_solution");
  const began = Date.now();
  await app.waitFor("both servers gone", async () => { const value = await ownProcesses(app, /bin\/clangd|rust-analyzer/); return { done: value.length === 0, value }; }, 10_000, 20);
  console.log(`# Rust and C++ servers stopped after ${Date.now() - began} ms`);
});

test("a real project: time to the first result and memory (V-T1)", { ...options, skip: options.skip || (process.env.CRAIDD_TS_PROJECT ? false : "set CRAIDD_TS_PROJECT") }, async (t) => {
  const { app, ed } = await start(t, "ts-real");
  await openSolution(app, process.env.CRAIDD_TS_PROJECT, "real");
  const file = process.env.CRAIDD_TS_FILE.split("/");
  const began = Date.now();
  await ed.open(...file);
  const opened = Date.now() - began;
  await ed.waitChip(/^typescript$/);
  const ready = Date.now() - began;
  await app.waitFor("diagnostics known", async () => { const text = await ed.problems(); return { done: !/not available yet|results pending/.test(text), value: text }; }, 60_000, 50);
  const known = Date.now() - began;
  await ed.goTo(process.env.CRAIDD_TS_HOVER);
  const hover = await ed.hover();
  const hovered = Date.now() - began;
  assert.ok(hover.length > 3);
  const errors = await ed.squiggles();
  const [server] = await ownProcesses(app, SERVER);
  const rust = process.env.CRAIDD_TS_RUST?.split("/");
  let both = null;
  if (rust) {
    await ed.open(...rust);
    both = (await ed.waitChip(/rust-analyzer/, 30_000)).text;
    assert.equal((await ownProcesses(app, SERVER)).length, 1);
    assert.ok((await ownProcesses(app, /bin\/rust-analyzer/)).length >= 1, "rust-analyzer beside it");
  }
  await app.screenshot("real");
  console.log(`# ${JSON.stringify({ file: file.join("/"), openedMs: opened, chipReadyMs: ready, diagnosticsKnownMs: known, hoveredMs: hovered, errors, server: await memory(server), hover: hover.slice(0, 80), both })}`);
});
