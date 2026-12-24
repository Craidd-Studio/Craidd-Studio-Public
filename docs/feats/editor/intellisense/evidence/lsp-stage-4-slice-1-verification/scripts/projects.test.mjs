// A wizard Tauri project (before and after install), JavaScript beside TypeScript, and server shutdown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, symlink, mkdtemp, readdir, readFile as read, readlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { project, start, openSolution, switchToLabel, sleep, WebDriver, options, SERVER, ownProcesses, servers, note, TSCONFIG, UTIL, rows, chip, hoverText, join, mkdir, writeFile, readFile } from "./lib.mjs";

const TEMPLATE = process.env.CRAIDD_TEMPLATE ?? "tauri-react";

test("a wizard Tauri project: all five features, npm install noticed, rust-analyzer beside it", { timeout: 600_000 }, async (t) => {
  const { app, ed } = await start(t, "v-wizard");
  const parent = await mkdtemp(join(tmpdir(), "cui-v-wiz-"));
  const request = { templateId: TEMPLATE, name: "wizapp", parent, setupConfigs: false, dotnetFramework: "net8.0", solutionPath: null };
  const plan = await app.invoke("preview_project_creation", { request });
  const made = await app.invoke("create_project_from_template", { request, expectedToken: plan.token });
  note("wizard", { destination: made.destination, files: plan.files.map((f) => f.path) });
  await openSolution(app, made.solutionPath, "wizapp");
  await ed.open("src", "main.tsx"); await ed.waitChip(/^typescript/); await sleep(4000);
  note("before install", { chip: await chip(ed), squiggles: await ed.squiggles(), rows: (await rows(ed)).slice(0, 700) });
  await app.screenshot("wizard-before-install");
  // Real packages from npm's cache, as a user's `npm install` would.
  let how = "npm install --offline";
  try { execFileSync("npm", ["install", "--offline", "--no-audit", "--no-fund"], { cwd: made.destination, stdio: "pipe", timeout: 120_000 }); }
  catch (error) {
    how = `copied packages (offline install failed: ${String(error.stderr).split("\n").slice(0, 3).join(" ")})`;
    await cp(join(process.cwd(), "node_modules"), join(made.destination, "node_modules"), { recursive: true, verbatimSymlinks: true });
  }
  note("install", how);
  await sleep(8000);
  const after = { chip: await chip(ed), squiggles: await ed.squiggles(), rows: (await rows(ed)).slice(0, 700) };
  note("after install", after);
  await app.screenshot("wizard-after-install");
  note("hover useState", await hoverText(ed, "8:35"));
  await ed.goTo("8:44"); note("signature", await ed.signature().catch((e) => e.message.slice(0, 80)));
  await ed.goTo("10:1"); await app.wd.keys(..."message."); await sleep(1200);
  note("completion on message.", (await ed.suggestions()).slice(0, 6));
  await ed.escape(); await ed.focus(); for (let n = 0; n < 6; n += 1) await app.wd.keys([WebDriver.KEYS.CONTROL, "z"]);
  // useState has two declarations, so Monaco shows both; `invoke` has one and is jumped to.
  await ed.goTo("8:35"); await ed.focus(); await app.wd.keys("\uE03C"); await sleep(2500);
  note("definition of useState", await app.wd.execute(`return document.querySelector(".zone-widget")?.innerText.replace(/\\s+/g, " ").slice(0, 200) ?? "NONE"`));
  await ed.escape(); await ed.goTo("3:11"); await ed.define("core.d.ts").then((uri) => note("definition of invoke", uri)).catch((e) => note("definition of invoke", e.message.slice(0, 150)));
  await ed.open("src-tauri", "src", "lib.rs"); await ed.waitChip(/rust-analyzer/, 90_000);
  note("rust file", await chip(ed));
  note("servers", [await servers(app), (await ownProcesses(app, /bin\/rust-analyzer/)).length]);
  await ed.open("src", "main.tsx"); await ed.waitChip(/^typescript/);
  assert.equal(after.squiggles, 0, "no false error once installed");
});

test("a JavaScript project and a TypeScript project in one solution", options, async (t) => {
  const lab = await project(t, {
    "web/tsconfig.json": TSCONFIG, "web/src/util.ts": UTIL, "web/src/use.ts": `import { addNumbers } from "./util";\nexport const t: string = addNumbers(1, 2);\n`,
    "tool/jsconfig.json": `{ "compilerOptions": { "checkJs": true, "module": "esnext", "moduleResolution": "bundler" } }\n`,
    "tool/helper.js": `/** @param {number} n */\nexport function twice(n) { return n * 2; }\n`,
    "tool/main.js": `import { twice } from "./helper.js";\ntwice("a");\n`,
    "tool/other.mjs": `export const a = 1;\na.\n`, "tool/common.cjs": `/** @type {string} */\nconst s = 5;\nmodule.exports = s;\n`,
    "web/src/m.mts": `export const s: string = 1;\n`, "web/src/c.cts": `export const s: string = 1;\n`,
  }, { "web/Web.craidd": "typescript", "tool/Tool.craidd": "javascript" });
  const { app, ed } = await start(t, "v-js-ts");
  await openSolution(app, lab.cln, "lab");
  const seen = {};
  for (const path of [["web", "src", "use.ts"], ["tool", "main.js"], ["tool", "other.mjs"], ["tool", "common.cjs"], ["web", "src", "m.mts"], ["web", "src", "c.cts"]]) {
    await ed.open(...path); await ed.waitChip(/^typescript/); await sleep(2500);
    seen[path.join("/")] = { squiggles: await ed.squiggles(), chip: (await chip(ed)).text };
  }
  const found = await rows(ed);
  note("files", seen); note("problems", found);
  note("servers", await servers(app));
  await app.screenshot("js-ts");
  // A change to one project's file reaches that project's server only, and it does reach it.
  await ed.open("tool", "main.js");
  await lab.write("tool/helper.js", `/** @param {string} n */\nexport function twice(n) { return n + n; }\n`);
  await sleep(3000);
  assert.equal(await ed.squiggles(), 0, "JavaScript sees its own helper change");
  await ed.open("web", "src", "use.ts"); await sleep(1500);
  assert.equal(await ed.squiggles(), 1);
  assert.ok(Object.values(seen).every((v) => v.squiggles >= 1), JSON.stringify(seen));
});

/** Every process whose command or folder mentions this lab: finds servers even after their parent has gone. */
async function stray(root) {
  const out = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const cwd = await readlink(`/proc/${name}/cwd`).catch(() => "");
    if (!cwd.startsWith(root)) continue;
    out.push(`${name} ${(await read(`/proc/${name}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", " ").slice(0, 200)}`);
  }
  return out;
}
const ALL = {
  "web/tsconfig.json": TSCONFIG, "web/src/util.ts": UTIL,
  "rs/Cargo.toml": `[package]\nname = "crate_one"\nversion = "0.1.0"\nedition = "2021"\n`, "rs/src/main.rs": "fn main() {}\n",
  "cc/compile_flags.txt": "-std=c++20\n", "cc/main.cpp": "int main() { return 0; }\n",
};
const ALLP = { "web/Web.craidd": "typescript", "rs/Crate.craidd": "rust", "cc/Native.craidd": "cpp" };
for (const [how, end] of [
  ["Exit IDE", async (app) => { await app.wd.execute(`setTimeout(() => window.__TAURI_INTERNALS__.invoke("exit_application"), 100)`); }],
  ["killing the app", async (app) => { const [pid] = await ownProcesses(app, /debug\/craidd-studio/); process.kill(pid, "SIGKILL"); }],
]) {
  test(`all three servers end on ${how}`, options, async (t) => {
    const lab = await project(t, ALL, ALLP);
    const { app, ed } = await start(t, `v-stop-${how.replaceAll(" ", "-")}`);
    await openSolution(app, lab.cln, "lab");
    // Rust first: File Discovery is matched by name, and two folders called src would confuse it.
    await ed.open("rs", "src", "main.rs"); await ed.waitChip(/rust-analyzer/, 90_000);
    await ed.open("cc", "main.cpp"); await ed.waitChip(/clangd/, 60_000);
    await ed.open("web", "src", "util.ts"); await ed.waitChip(/^typescript/);
    await sleep(2000);
    const running = await stray(lab.root);
    note("running", running);
    const began = Date.now();
    await end(app);
    app.crashed = true; // the window is gone: nothing more to ask the page
    let left = running;
    while (left.length && Date.now() - began < 15_000) { await sleep(200); left = await stray(lab.root); }
    note(`${how}`, { left, afterMs: Date.now() - began });
    assert.deepEqual(left, []);
  });
}

test("Ctrl+Q closes one of two windows: its three servers end, the other's stay", { timeout: 400_000 }, async (t) => {
  const lab = await project(t, ALL, ALLP);
  const { app, ed } = await start(t, "v-stop-window");
  const labels = [];
  for (let n = 0; n < 2; n += 1) {
    labels.push(await openSolution(app, lab.cln, "lab"));
    await ed.open("rs", "src", "main.rs"); await ed.waitChip(/rust-analyzer/, 90_000);
    await ed.open("cc", "main.cpp"); await ed.waitChip(/clangd/, 60_000);
    await ed.open("web", "src", "util.ts"); await ed.waitChip(/^typescript/);
    await sleep(3000);
  }
  const count = async () => { const all = await stray(lab.root); return { typescript: all.filter((l) => /\/ts7\//.test(l)).length, clangd: all.filter((l) => /clangd/.test(l)).length, rustAnalyzer: all.filter((l) => /bin\/rust-analyzer/.test(l)).length }; };
  const before = await count(); note("with two windows", before);
  await ed.focus(); await app.wd.keys([WebDriver.KEYS.CONTROL, "q"]).catch((e) => note("keys", e.message.slice(0, 100)));
  await sleep(6000);
  await switchToLabel(app, labels[0]);
  const after = await count(); note("after Ctrl+Q in window 2", after);
  assert.deepEqual(after, { typescript: before.typescript / 2, clangd: before.clangd / 2, rustAnalyzer: before.rustAnalyzer / 2 });
  await app.invoke("lsp_close_solution"); await sleep(3000);
  note("after closing the solution", await stray(lab.root));
  assert.deepEqual(await stray(lab.root), []);
});

test("Ctrl+Q on the only window: its servers end", { timeout: 400_000 }, async (t) => {
  const lab = await project(t, ALL, ALLP);
  const { app, ed } = await start(t, "v-stop-only-window");
  await openSolution(app, lab.cln, "lab");
  await ed.open("rs", "src", "main.rs"); await ed.waitChip(/rust-analyzer/, 90_000);
  await ed.open("cc", "main.cpp"); await ed.waitChip(/clangd/, 60_000);
  await ed.open("web", "src", "util.ts"); await ed.waitChip(/^typescript/);
  await sleep(3000);
  note("running", (await stray(lab.root)).length);
  await ed.focus(); await app.wd.keys([WebDriver.KEYS.CONTROL, "q"]).catch((e) => note("keys", e.message.slice(0, 100)));
  app.crashed = true;
  await sleep(8000);
  const [main] = await ownProcesses(app, /debug\/craidd-studio/);
  note("after Ctrl+Q", { appStillRunning: Boolean(main), left: await stray(lab.root), handles: await app.wd.windowHandles().catch((e) => e.message.slice(0, 80)) });
  assert.deepEqual(await stray(lab.root), []);
});

for (const windows of [1, 2]) {
  test(`close_linked_window on the window itself (${windows} open): its servers end`, { timeout: 400_000 }, async (t) => {
    const lab = await project(t, ALL, ALLP);
    const { app, ed } = await start(t, `v-stop-self-${windows}`);
    const labels = [];
    for (let n = 0; n < windows; n += 1) {
      labels.push(await openSolution(app, lab.cln, "lab"));
      await ed.open("rs", "src", "main.rs"); await ed.waitChip(/rust-analyzer/, 90_000);
      await ed.open("cc", "main.cpp"); await ed.waitChip(/clangd/, 60_000);
      await ed.open("web", "src", "util.ts"); await ed.waitChip(/^typescript/);
      await sleep(3000);
    }
    note("running", (await stray(lab.root)).length);
    // Not awaited: the window that would receive the reply is the one being destroyed.
    await app.wd.execute(`setTimeout(() => window.__TAURI_INTERNALS__.invoke("close_linked_window", { targetLabel: arguments[0] }).catch((e) => console.error(e)), 200)`, [labels.at(-1)]);
    await sleep(8000);
    app.crashed = true;
    const left = await stray(lab.root);
    note(`after closing itself, ${windows} open`, { processesLeft: left.length, handles: await app.wd.windowHandles().then((h) => h.length, (e) => e.message.slice(0, 80)) });
    assert.equal(left.length, (windows - 1) * 5);
  });
}
