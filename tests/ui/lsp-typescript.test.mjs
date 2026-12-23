// Language servers in the real IDE: TypeScript 7 (Stage 4, V-T1 to V-T5), with Rust and C++ checked again beside it.
// Opt-in: CRAIDD_TEST_TS7=<folder holding a TypeScript 7 `tsc`>. Every project is a disposable copy.
// CRAIDD_TS_PROJECT=<a .cln>, CRAIDD_TS_FILE=src/App.tsx and CRAIDD_TS_HOVER=7:10 also measure a real project.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { launch, openSolution, switchToLabel } from "./lib/harness.mjs";
import { editorOf, memory, ownProcesses, sleep } from "./lib/editor.mjs";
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
const start = async (t, name, { server = true } = {}) => {
  const app = await launch(name, { environment: server ? { PATH: `${TS7}:${process.env.PATH}` } : {} });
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
