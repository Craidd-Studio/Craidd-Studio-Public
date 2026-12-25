// Finding LLDB, its version line, the missing-debugger notice and one-thread Step, in the real IDE.
// Needs cargo, cmake, g++ and lldb-dap. Stand-ins take the place of versions that are not installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, openSolution } from "./lib/harness.mjs";
import { ownProcesses, sleep } from "./lib/editor.mjs";
import { start } from "./lib/debugger.mjs";
import { WebDriver } from "./lib/webdriver.mjs";

const { F5, SHIFT } = WebDriver.KEYS;
const options = { timeout: 240_000 };
const REAL = process.env.PATH.split(":").map((folder) => join(folder, "lldb-dap")).find(existsSync);
const LANGUAGES = {
  rust: { folder: "RustExclusiveStep", method: "cargo", command: "cargo run -- runs", file: "src/main.rs", program: /rust-exclusive-step/ },
  cpp: { folder: "CppExclusiveStep", method: "cmake", command: "cmake --build build --target cpp-exclusive-step -- runs", file: "main.cpp", program: /cpp-exclusive-step/ },
};

/** Disposable projects, and a PATH with every program of this computer except its debuggers. */
async function lab(t, ...languages) {
  const [folder, tools] = await Promise.all(["solution", "tools"].map((name) => mkdtemp(join(tmpdir(), `debugger-setup-${name}-`))));
  t.after(() => Promise.all([folder, tools].map((path) => rm(path, { recursive: true, force: true }))));
  const bin = join(tools, "bin"); // Craidd runs nothing from inside a solution to learn its version.
  await mkdir(bin);
  for (const from of process.env.PATH.split(":")) {
    for (const name of await readdir(from).catch(() => [])) {
      if (!/^(lldb|netcoredbg)/.test(name)) await symlink(join(from, name), join(bin, name)).catch(() => {});
    }
  }
  for (const language of languages) {
    const { folder: name } = LANGUAGES[language];
    await cp(join(ROOT, "experiments/lldb-native-thread-control", name), join(folder, name), { recursive: true, filter: (path) => !/\/(target|build|runs)$/.test(path) });
  }
  const project = (language) => `${LANGUAGES[language].folder}/${LANGUAGES[language].folder}.craidd`;
  await writeFile(join(folder, "lab.cln"), `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ${JSON.stringify(languages.map(project))}\n` + languages.map((language) =>
    `\n[[config]]\nname = "Debug ${language}"\nkind = "debug"\ntarget = "${project(language)}"\nmethod = "${LANGUAGES[language].method}"\ncommand = "${LANGUAGES[language].command}"\n`).join(""));
  /** Answers --version as LLVM does, notes that it was started, and is otherwise the installed LLDB. */
  const standIn = async (name, version) => {
    const path = join(bin, name);
    await writeFile(path, `#!/bin/sh\nif [ "$1" = --version ]; then printf 'lldb-dap: LLVM (http://llvm.org/):\\n  LLVM version ${version}\\n  Optimized build.\\nliblldb: lldb version ${version}\\n'; exit; fi\necho ${name} >> '${tools}/started'\nexec '${REAL}' "$@"\n`);
    await chmod(path, 0o755);
    return path;
  };
  return { folder, tools, cln: join(folder, "lab.cln"), environment: { PATH: bin, CARGO_TARGET_DIR: join(tools, "target") }, standIn };
}
const notice = (ide) => ide.app.wd.execute("return document.body.innerText.match(/Debugger not detected[^]{0,60}?is missing/)?.[0] ?? null;");
const debuggers = async (ide, language) => (await ide.app.invoke("get_toolchain", { language })).tools.filter((tool) => tool.role === "debugger");

for (const [language, { folder: project, file, program }] of Object.entries(LANGUAGES)) {
  test(`${language}: with only versioned LLDB names, the newest is found, debugs, shows its version, and steps one thread`, options, async (t) => {
    const { folder, tools, cln, environment, standIn } = await lab(t, language);
    for (const [name, version] of [["lldb-dap-9", "9.0.1"], ["lldb-dap-20", "20.1.8"], ["lldb-dap-21", "21.1.8"]]) await standIn(name, version);
    const ide = await start(t, `debugger-setup-${language}`, program, environment);
    await openSolution(ide.app, cln, "lab");
    await ide.app.waitFor("the tools are checked", async () => ({ done: (await ide.app.invoke("get_toolchain", { language })).scanned }));
    assert.deepEqual((await debuggers(ide, language)).map((tool) => [tool.name, tool.version]), [
      ["lldb-dap-21", "lldb version 21.1.8"], ["lldb-dap-20", "lldb version 20.1.8"], ["lldb-dap-9", "lldb version 9.0.1"]]);
    await sleep(1000);
    assert.equal(await notice(ide), null);

    const line = (await readFile(join(folder, project, file), "utf8")).split("\n").findIndex((text) => text.includes("BREAK_NATIVE")) + 1;
    const name = file.split("/").at(-1);
    await ide.breakpoint(`${project}/${file}`, line);
    await ide.key(F5);
    await ide.at(`${name}:${line}`, 120_000);
    assert.equal((await readFile(join(tools, "started"), "utf8")).trim(), "lldb-dap-21");

    // The stand-in is the installed LLDB, so this holds for a version listed as shown to work.
    const counters = async () => (await Promise.all([1, 2].map((n) => readFile(join(folder, project, `runs/worker-${n}.txt`), "utf8")))).map(Number);
    assert.deepEqual(await counters(), [0, 0]);
    for (const next of [line + 1, line + 2]) {
      await ide.app.waitFor("one-thread Step is offered", async () => { await ide.app.wd.click(await ide.app.wd.find("//button[@aria-label='Experimental: Step selected thread only' and not(@disabled)]")); return { done: true }; }, 10_000, 100);
      await ide.at(`${name}:${next}`);
    }
    await ide.app.screenshot("one-thread-step");
    assert.equal((await counters()).filter(Boolean).length, 1, `only the selected thread moved: ${await counters()}`);
    await ide.key([SHIFT, F5]);
    await ide.ended();
    assert.deepEqual(await ownProcesses(ide.app, program), []);
  });
}

test("the missing-debugger notice follows the choice of a debugger", options, async (t) => {
  const { tools, cln, environment, standIn } = await lab(t, "rust", "cpp");
  const ide = await start(t, "debugger-setup-notice", /exclusive-step/, environment);
  await openSolution(ide.app, cln, "lab");
  const shows = (what, pattern, ms) => ide.app.waitFor(what, async () => { const value = await notice(ide); return { done: pattern ? pattern.test(value ?? "") : value === null, value }; }, ms, 100);
  await shows("both are missing", /C\+\+: lldb-dap · Rust|Rust: lldb-dap · C\+\+/, 20_000);
  await ide.app.screenshot("both-missing");
  const chosen = await standIn("lldb-elsewhere", "21.1.8");
  const choose = (language, path) => ide.app.invoke("set_tool_default", { language, role: "debugger", path });
  await choose("rust", chosen);
  await shows("only C++ is missing", /detected[^R]*C\+\+: lldb-dap is/, 3_000);
  await choose("cpp", chosen);
  await shows("the notice is gone", null, 3_000);
  await choose("cpp", null);
  await shows("the notice is back", /C\+\+: lldb-dap is/, 3_000);
  // One that is installed meanwhile is found by Rescan.
  await standIn("lldb-dap-20", "20.1.8");
  await ide.app.invoke("scan_toolchain", { language: "cpp" });
  await shows("the notice is gone again", null, 3_000);
  assert.ok(!existsSync(join(tools, "started")), "nothing was debugged");
});
