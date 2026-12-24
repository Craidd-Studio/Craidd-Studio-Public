// Files shown only in the side view: their errors must be in Problems and the status bar, once, in every language.
// Opt-in: CRAIDD_TEST_SIDE_VIEW=1, with rust-analyzer and clangd installed. TypeScript also needs CRAIDD_TEST_TS7=<folder holding a TypeScript 7 `tsc`>.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { launch, openSolution } from "./lib/harness.mjs";
import { editorOf, ownProcesses, sleep } from "./lib/editor.mjs";

const TS7 = process.env.CRAIDD_TEST_TS7;
const enabled = process.env.CRAIDD_TEST_SIDE_VIEW === "1";
const SIDE = "[aria-label='Side editor group']";

const LANGUAGES = [
  { name: "TypeScript", skip: TS7 ? false : "set CRAIDD_TEST_TS7", language: "typescript", server: /tsc --lsp --stdio/, file: "side.ts", other: "main.ts", code: /2322/,
    files: { "tsconfig.json": `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext" }, "include": ["*.ts"] }\n`,
      "main.ts": "export const fine = 1;\n", "side.ts": `export const wrong: string = 1;\n` } },
  { name: "Rust", language: "rust", server: /bin\/rust-analyzer/, file: "side.rs", other: "main.rs", code: /E0308/,
    files: { "Cargo.toml": `[package]\nname = "lab"\nversion = "0.1.0"\nedition = "2021"\n[[bin]]\nname = "lab"\npath = "main.rs"\n`,
      "main.rs": "mod side;\nfn main() { side::wrong(); }\n", "side.rs": `pub fn wrong() {\n    let _text: String = 1;\n}\n` } },
  { name: "C++", language: "cpp", server: /bin\/clangd/, file: "side.cpp", other: "main.cpp", code: /side\.cpp/,
    files: { "compile_flags.txt": "-std=c++20\n", "main.cpp": "int main() { return 0; }\n", "side.cpp": `const char* wrong = 1;\n` } },
];

async function begin(t, { name, language, files }) {
  const root = await mkdtemp(join(tmpdir(), "cui-side-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const all = { ...files, "lab.cln": `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`,
    "Lab.craidd": `[project]\nname = "Lab"\nlanguage = "${language}"\nroot = "."\n` };
  for (const [path, text] of Object.entries(all)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
  const app = await launch(`side-view-${basename(name).replaceAll("+", "p").toLowerCase()}`,
    { environment: { PATH: [...(TS7 ? [TS7] : []), process.env.PATH].join(":") } });
  t.after(() => app.close());
  await openSolution(app, join(root, "lab.cln"), "lab");
  const ed = editorOf(app);
  return { app, ed,
    /** Through the file's own menu in File Discovery, as a user does it. */
    async openBeside(file) {
      await app.waitFor(`the menu of ${file}`, async () => ({ done: await app.wd.execute(`
        const discovery = [...document.querySelectorAll("span")].find((e) => e.textContent.trim() === "File Discovery")?.parentElement.parentElement;
        const row = [...discovery?.querySelectorAll("span") ?? []].find((e) => e.childElementCount === 0 && e.textContent.trim() === arguments[0]);
        if (!row) return false;
        const at = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: at.x + 5, clientY: at.y + 5 }));
        return true;`, [file]) }), 20_000, 200);
      await app.wd.click(await app.wd.find("//button[normalize-space()='Open in Side Window']"));
      await app.waitFor(`${file} in the side view`, async () => ({ done: await app.wd.execute(`return document.querySelector("${SIDE} .view-line") !== null && document.querySelector("${SIDE} span[title]").textContent === arguments[0]`, [file]) }), 10_000, 50);
    },
    closeSide: async () => app.wd.click(await app.wd.find("//button[@title='Close side group']")),
    underlines: () => app.wd.execute(`return document.querySelectorAll("${SIDE} .squiggly-error").length`),
    /** What the user reads: the status bar's error count, and the Problems rows that name the file. */
    async counted(file) {
      const text = await ed.problems();
      const errors = await app.wd.execute(`return Number(document.querySelector("[title^='Errors from the last build']").textContent.replace(/\\D/g, ""))`);
      return { errors, rows: text.split("\n").filter((line) => line.includes(file)).length, text };
    } };
}
/** The state a user sees must hold, not only pass by. */
async function settled(app, what, read, test, ms = 60_000, hold = 1500) {
  let since = 0;
  return app.waitFor(what, async () => { const value = await read(); if (!test(value)) since = 0; else since ||= Date.now(); return { done: since > 0 && Date.now() - since >= hold, value }; }, ms, 200);
}

for (const lab of LANGUAGES) {
  test(`${lab.name}: errors of a file only in the side view are counted, once, until the side view closes`, { timeout: 200_000, skip: enabled ? lab.skip ?? false : "set CRAIDD_TEST_SIDE_VIEW=1" }, async (t) => {
    const { app, ed, openBeside, closeSide, underlines, counted } = await begin(t, lab);
    await openBeside(lab.file);
    // Before the fix this is where it stops; say what was on screen, which differs per language.
    const seen = await settled(app, "the error in Problems and the status bar", () => counted(lab.file), (v) => v.errors >= 1 && v.rows >= 1, 45_000)
      .catch(async (error) => { await sleep(500); await app.screenshot("not-counted"); assert.fail(`not counted; underlines in the side view: ${await underlines()}; ${JSON.stringify(await counted(lab.file))}; ${error.message}`); });
    assert.match(seen.text, lab.code);
    assert.ok(await underlines() >= 1, "underlined too");
    await app.screenshot("side-only");
    // rust-analyzer also reports the whole project from cargo, a little later.
    const alone = lab.language === "rust" ? (await settled(app, "all of Rust's reports", () => counted(lab.file), (v) => v.errors >= 1, 60_000, 6000)).errors : seen.errors;

    await ed.open(lab.file);
    assert.equal(await app.wd.execute("return [...document.querySelectorAll('.monaco-editor[data-uri]')].filter((e) => e.getBoundingClientRect().width > 0).length"), 2, "both views show it");
    const both = await settled(app, "the same count in both views", () => counted(lab.file), (v) => v.errors === alone);
    if (lab.language !== "rust") assert.equal(both.rows, seen.rows, "one file, listed once");
    await app.screenshot("both-views");

    await ed.open(lab.other);
    await settled(app, "the same count with another file in the main view", () => counted(lab.file), (v) => v.errors === alone);
    await closeSide();
    await settled(app, "still counted: its tab was in the main view", () => counted(lab.file), (v) => v.errors === alone);
  });

  test(`${lab.name}: the count clears when the side view closes`, { timeout: 200_000, skip: enabled ? lab.skip ?? false : "set CRAIDD_TEST_SIDE_VIEW=1" }, async (t) => {
    const { app, ed, openBeside, closeSide, underlines, counted } = await begin(t, lab);
    await ed.open(lab.other);
    // cargo's own check covers closed files too, so Rust starts from its count, not from zero.
    if (lab.language === "rust") await settled(app, "cargo's report", () => counted(lab.file), (v) => v.errors >= 1);
    const before = (await settled(app, "a steady start", () => counted(lab.file), () => true, 60_000, 4000)).errors;
    if (lab.language !== "rust") assert.equal(before, 0);
    await openBeside(lab.file);
    await settled(app, "counted beside another file", () => counted(lab.file), (v) => v.errors > before && v.rows >= 1);
    await closeSide();
    await settled(app, "cleared", () => counted(lab.file), (v) => v.errors === before, 20_000);
    await app.screenshot("cleared");
    await openBeside(lab.file);
    await settled(app, "counted again", () => counted(lab.file), (v) => v.errors > before);
    assert.ok(await underlines() >= 1);

    // Restart is offered for the main view's file; the side view's file must come back with it.
    const running = await ownProcesses(app, lab.server);
    assert.ok(running.length >= 1, "the server runs");
    for (const pid of running) process.kill(pid, "SIGKILL");
    await settled(app, "gone with the old server", () => counted(lab.file), (v) => v.errors === 0, 20_000);
    await app.wd.click(await app.wd.find("//button[starts-with(@aria-label,'Restart ')]"));
    await settled(app, "counted by the new server", () => counted(lab.file), (v) => v.errors > before, 90_000);
  });
}
