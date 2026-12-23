// Second round: try to make Craidd run a program from inside an open solution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, symlink, rm } from "node:fs/promises";
import { project, start, openSolution, switchToLabel, sleep, options, note, TS7, SERVER, ownProcesses, TSCONFIG, UTIL, rows, chip, join, mkdir, writeFile, readFile, readlink } from "./lib.mjs";

const clean = (PATH) => PATH.split(":").filter((d) => !/npm-global|ts7/.test(d)).join(":");
const TOOLS = ["tsc", "node", "cargo", "rustc", "rust-analyzer", "clangd", "cmake", "git"];
/** Fake tools that note every call, inside `dir`. */
async function fakes(dir, log, names = TOOLS) {
  await mkdir(dir, { recursive: true });
  for (const name of names) {
    await writeFile(join(dir, name), `#!/bin/sh\necho "$0 $* | cwd $PWD | parent $(tr '\\0' ' ' </proc/$PPID/cmdline | cut -c1-90)" >> '${log}'\necho 'Version 7.1.2'\n`);
    await chmod(join(dir, name), 0o755);
  }
}
const calls = (log) => readFile(log, "utf8").then((t) => t.trim().split("\n")).catch(() => []);
const servers = async (app) => Promise.all((await ownProcesses(app, /rust-analyzer$|clangd |tsc --lsp/)).map((p) => readlink(`/proc/${p}/exe`).catch(() => "?")));
const toolchain = async (app, language, command = "scan_toolchain") => (await app.invoke(command, { language })).tools.map((t) => `${t.role}:${t.path}`);
const RS = { "rs/Cargo.toml": `[package]\nname = "rs"\nversion = "0.1.0"\nedition = "2021"\n`, "rs/src/main.rs": `fn main() {\n    let n: String = 1;\n}\n`, "cc/main.cpp": `int main() {\n    const char* n = 1;\n}\n`, "cc/compile_flags.txt": "-std=c++20\n" };
/** Unfold a top-level folder in File Discovery, so a nested `src` is found under it. */
const unfold = async (app, name) => {
  await app.wd.execute(`const head = [...document.querySelectorAll("span, div")].find((e) => e.childElementCount === 0 && /^file discovery$/i.test(e.textContent.trim()));
    [...document.querySelectorAll("span")].find((e) => e.childElementCount === 0 && e.textContent.trim() === arguments[0] && e.getBoundingClientRect().left < 300 && e.getBoundingClientRect().top > head.getBoundingClientRect().top).click();`, [name]);
  await sleep(1500);
};
const THREE = { "rs/Rs.craidd": "rust", "cc/Cc.craidd": "cpp", "Plain.craidd": "typescript" };
const X = () => ({ "tsconfig.json": TSCONFIG, "src/util.ts": UTIL, ...RS });
const Y = () => ({ "tsconfig.json": TSCONFIG, "src/other.ts": "export const n: number = 1;\n" });
const YP = { "Plain.craidd": "typescript" };

async function twoSolutions(t, name, { outside }) {
  const x = await project(t, X(), THREE);
  const y = await project(t, Y(), YP);
  const log = `${x.root}-ran.log`;
  await fakes(join(x.root, "tools/bin"), log);
  await fakes(join(x.root, "node_modules/typescript/bin"), log, ["tsc"]);
  const PATH = [join(x.root, "tools/bin"), join(x.root, "node_modules/typescript/bin"), ...(outside ? [TS7] : []), clean(process.env.PATH)].join(":");
  const { app, ed } = await start(t, name, { environment: { PATH } });
  return { app, ed, x, y, log };
}

test("X open in one window: the other window, Rescan and Preferences never run it; after closing X its tools count again", options, async (t) => {
  const { app, ed, x, y, log } = await twoSolutions(t, "r2-two", { outside: true });
  const one = await openSolution(app, x.cln, "lab");
  await ed.open("src", "util.ts"); await ed.waitChip(/^typescript/); await sleep(3000);
  const two = await openSolution(app, y.cln, "lab");
  await ed.open("src", "other.ts"); await ed.waitChip(/^typescript/); await sleep(3000);
  const scanned = {};
  for (const language of ["typescript", "rust", "cpp"]) scanned[language] = await toolchain(app, language);
  note("Rescan in the Y window while X is open", scanned);
  const refused = {};
  for (const [language, tool] of [["typescript", "tsc"], ["rust", "rust-analyzer"], ["cpp", "clangd"]])
    refused[language] = await app.invoke("set_tool_default", { language, role: "language_server", path: join(x.root, "tools/bin", tool) }).then(() => "ACCEPTED", (e) => String(e.message).slice(0, 160));
  note("Preferences choice of X's servers from the Y window", refused);
  const whileOpen = await calls(log);
  note("calls while X is open", whileOpen);
  note("servers", await servers(app));
  // Close X's window; only Y stays.
  await switchToLabel(app, one);
  await app.wd.execute(`const label = arguments[0]; setTimeout(() => window.__TAURI_INTERNALS__.invoke("close_linked_window", { targetLabel: label }), 0);`, [one]);
  await sleep(3000);
  await switchToLabel(app, two);
  const after = await toolchain(app, "typescript");
  note("Rescan after X closed", after);
  note("calls after X closed", (await calls(log)).slice(whileOpen.length));
  assert.equal(whileOpen.length, 0, "something inside X ran while X was open");
  assert.ok(after.some((l) => l.startsWith(`language_server:${x.root}`)), "X's tsc counts again once X is closed");
});

test("X's servers are refused and ones outside start, for Rust, C++ and TypeScript", options, async (t) => {
  const { app, ed, x, log } = await twoSolutions(t, "r2-three", { outside: true });
  // cargo and rustc have their own case below.
  for (const name of ["cargo", "rustc"]) await rm(join(x.root, "tools/bin", name));
  await openSolution(app, x.cln, "lab");
  // TypeScript and C++ first: once `rs` is unfolded its `src` comes before the other one.
  await ed.open("src", "util.ts"); await ed.waitChip(/^typescript/);
  await ed.open("cc", "main.cpp"); await ed.waitChip(/^clangd/, 60_000);
  await unfold(app, "rs");
  await ed.open("rs", "src", "main.rs"); await ed.waitChip(/^rust-analyzer$/, 90_000);
  await ed.waitProblems((text) => /main\.rs:2/.test(text), "a Rust error", 60_000);
  await sleep(3000);
  note("servers", await servers(app));
  note("cargo and git calls, and any other", await calls(log));
  await app.screenshot("three");
  assert.equal((await calls(log)).filter((c) => /\/(tsc|rust-analyzer|clangd|node) /.test(c)).length, 0);
  assert.ok((await servers(app)).every((exe) => !exe.startsWith(x.root)));
});

test("X opened through a symlink, and a symlink outside that leads into X", options, async (t) => {
  const x = await project(t, X(), THREE);
  const log = `${x.root}-ran.log`;
  await fakes(join(x.root, "tools/bin"), log, ["tsc", "node", "rust-analyzer", "clangd"]);
  const alias = `${x.root}-alias`, links = `${x.root}-links`;
  await symlink(x.root, alias); await mkdir(links);
  for (const name of ["tsc", "node", "rust-analyzer", "clangd"]) await symlink(join(alias, "tools/bin", name), join(links, name));
  t.after(async () => { await rm(alias, { force: true }); await rm(links, { recursive: true, force: true }); });
  const { app, ed } = await start(t, "r2-alias", { environment: { PATH: `${links}:${clean(process.env.PATH)}` } });
  await openSolution(app, join(alias, "lab.cln"), "lab");
  await ed.open("src", "util.ts"); await sleep(6000);
  const found = { chip: await chip(ed), scan: await toolchain(app, "typescript"), ran: await calls(log) };
  note("through links", found);
  assert.equal(found.ran.length, 0);
});

test("scanned before X was opened, then opened", options, async (t) => {
  const { app, ed, x, log } = await twoSolutions(t, "r2-before", { outside: false });
  const before = await toolchain(app, "typescript");
  const ran = (await calls(log)).length;
  note("scan with no solution open", { found: before, ran });
  await openSolution(app, x.cln, "lab");
  await ed.open("src", "util.ts"); await sleep(6000);
  const shown = await toolchain(app, "typescript", "get_toolchain");
  const rescanned = await toolchain(app, "typescript");
  note("after opening", { chip: await chip(ed), shown, rescanned, newCalls: (await calls(log)).slice(ran), servers: await servers(app) });
  assert.equal((await calls(log)).length, ran);
});

test("a folder like a home directory, opened as a solution, with its only TypeScript inside", options, async (t) => {
  const home = await project(t, { "tsconfig.json": TSCONFIG, "src/util.ts": UTIL }, YP);
  const log = `${home.root}-ran.log`;
  await fakes(join(home.root, ".npm-global/bin"), log, ["tsc"]);
  const { app, ed } = await start(t, "r2-home", { environment: { PATH: `${join(home.root, ".npm-global/bin")}:${clean(process.env.PATH)}` } });
  await openSolution(app, home.cln, "lab");
  await ed.open("src", "util.ts"); await sleep(6000);
  const found = { chip: await chip(ed), problems: await rows(ed), ran: await calls(log) };
  note("home-like", found);
  await app.screenshot("home-like");
  assert.equal(found.ran.length, 0);
  assert.match(found.chip.title + found.problems, /inside the open solution/);
});

test("a folder window inside X that moves to the parent solution", options, async (t) => {
  const x = await project(t, X(), THREE);
  const log = `${x.root}-ran.log`;
  await fakes(join(x.root, "tools/bin"), log, ["tsc", "node", "rust-analyzer", "clangd"]);
  const { app, ed } = await start(t, "r2-parent", { environment: { PATH: `${join(x.root, "tools/bin")}:${TS7}:${clean(process.env.PATH)}` } });
  const label = await app.invoke("open_workspace_window", { entry: { path: join(x.root, "src"), kind: "folder", name: "src", windowLabel: "" } });
  await sleep(5000); await switchToLabel(app, label);
  const buttons = () => app.wd.execute(`return [...document.querySelectorAll("button")].map((b) => b.textContent.trim()).filter(Boolean)`);
  note("folder window offers", await buttons());
  await app.screenshot("folder");
  await app.wd.execute(`[...document.querySelectorAll("button")].find((b) => /parent|lab\\.cln|Open .*solution/i.test(b.textContent) && !/Open Solution…/.test(b.textContent))?.click();`);
  await sleep(5000);
  note("title after", await app.invoke("plugin:window|title", { label }));
  await ed.open("src", "util.ts"); await sleep(6000);
  note("after the switch", { chip: await chip(ed), scan: await toolchain(app, "typescript"), ran: await calls(log) });
  await app.screenshot("parent");
  assert.equal((await calls(log)).length, 0);
});

test("a user's tsc build step still runs", options, async (t) => {
  const lab = await project(t, { "tsconfig.json": TSCONFIG, "src/a.ts": 'export const n: number = "s";\n', ...RS }, { "rs/Rs.craidd": "rust", "Plain.craidd": "typescript" });
  const cln = await lab.read("lab.cln");
  await lab.write("lab.cln", `${cln}default_config = "Types"\n\n[[config]]\nname = "Types"\nkind = "build"\ntarget = "Plain.craidd"\nmethod = "npm"\ncommand = "tsc --noEmit -p ."\n`);
  const { app, ed } = await start(t, "r2-build", { environment: { PATH: `${TS7}:${process.env.PATH}` } });
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "a.ts"); await ed.waitChip(/^typescript/);
  const press = () => app.wd.execute(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("🔨")).click();`);
  const output = async () => { await ed.tab("Output"); return app.wd.execute("return document.body.innerText"); };
  await press(); await sleep(8000);
  const types = await output();
  await app.screenshot("tsc-build");
  note("tsc build step", { output: (types.match(/.*(TS2322|error|tsc ).*/g) ?? []).slice(0, 8), problems: (await rows(ed)).slice(0, 500) });
  assert.match(await output(), /TS2322/);
});

test("Rust: a cargo and rustc inside the solution, on PATH, when a file is opened", options, async (t) => {
  const x = await project(t, { ...RS }, { "rs/Rs.craidd": "rust" });
  const log = `${x.root}-ran.log`;
  await fakes(join(x.root, "tools/bin"), log, ["cargo", "rustc"]);
  const { app, ed } = await start(t, "r2-cargo", { environment: { PATH: `${join(x.root, "tools/bin")}:${clean(process.env.PATH)}` } });
  await openSolution(app, x.cln, "lab");
  await unfold(app, "rs");
  await ed.open("rs", "src", "main.rs"); await sleep(15_000);
  const found = { chip: await chip(ed), ran: await calls(log) };
  note("cargo inside", found);
  await app.screenshot("cargo");
  assert.equal(found.ran.length, 0, "a program inside the solution was run");
});

test("a cargo build still runs", options, async (t) => {
  const lab = await project(t, { ...RS }, { "rs/Rs.craidd": "rust" });
  const { app, ed } = await start(t, "r2-cargo-build");
  await openSolution(app, lab.cln, "lab");
  await unfold(app, "rs");
  await ed.open("rs", "src", "main.rs"); await sleep(3000);
  await app.wd.execute(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("🔨")).click();`);
  await sleep(10_000);
  await ed.tab("Output");
  const output = await app.wd.execute("return document.body.innerText");
  note("cargo build", (output.match(/.*(E0308|cargo |could not compile).*/g) ?? []).slice(0, 6));
  await app.screenshot("cargo-build");
  assert.match(output, /E0308|could not compile/);
});
