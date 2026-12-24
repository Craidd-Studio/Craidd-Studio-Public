// Recheck of F1, F2 and the smaller findings, in the real IDE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, readdir, readlink, rm } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { note, flat, project, shot, listeners, openSolution, ownProcesses, start, sleep, status, F5, F9, F10, F11, SHIFT } from "./lib.mjs";
import { APP, VITE, only, at, LIB, MAIN, TALLY, setup, parts, toggle, snap, threads, choose, windowThreads, program, running, portOf, listeningOn, stop, tail, selected, describe } from "./tauri-lib.mjs";

/** Every process of this user whose executable matches, wherever it has been reparented to. */
async function anywhere(pattern) {
  const found = [];
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    const exe = await readlink(`/proc/${pid}/exe`).catch(() => "");
    const state = await readFile(`/proc/${pid}/stat`, "utf8").then((s) => s.split(")").at(-1).trim()[0], () => "Z");
    if (state !== "Z" && pattern.test(exe)) found.push(Number(pid));
  }
  return found;
}
const OURS = /scratchpad\/target\/[^/]+\/app( \(deleted\))?$/;
const dap = (ide) => ownProcesses(ide.app, /^\S*lldb-dap\b/);
const own = (ide) => ownProcesses(ide.app, /CRAIDD_NODE_DEBUG_ADAPTER/);

/** Kill lldb-dap (and, if asked, Craidd's adapter at the same moment) and see that nothing is left. */
async function killAndCheck(ide, p, how, { both = false } = {}) {
  const pids = [...await dap(ide), ...(both ? await own(ide) : [])];
  assert.ok(pids.length >= (both ? 2 : 1), `${how}: debugger processes found`);
  const started = Date.now();
  for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch {} // This test's own debugger.
  let left;
  for (;;) {
    left = { app: await anywhere(OURS), ports: listeningOn(p.ports.map(portOf)).length, vite: listeningOn([VITE]).length };
    if ((!left.app.length && !left.ports && !left.vite) || Date.now() - started > 15_000) break;
    await sleep(100);
  }
  await sleep(1500);
  const clean = !left.app.length && !left.ports && !left.vite;
  note(`lldb-dap killed ${how}`, { clean, ms: Date.now() - started - 1500, left, session: await snap(ide), said: /ended unexpectedly, so Craidd ended/.test(await ide.output()) });
  for (const pid of left.app) process.kill(pid, "SIGKILL"); // Left behind by this test.
}

test("f1: lldb-dap dies in each state of a Tauri session", only("f1"), async (t) => {
  const ide = await setup(t, { name: "f1" });
  await ide.ed.open(...parts(MAIN));
  note("before", { apps: await anywhere(OURS) });
  const go = async () => { await ide.key(F5); return running(ide); };
  const pausedAt = async (where) => { await ide.key(F5); await ide.at(where, 200_000); return program(ide); };
  let p = await go(); await killAndCheck(ide, p, "while the app runs");
  p = await go(); await killAndCheck(ide, p, "and Craidd's adapter together", { both: true });
  await ide.breakpoint(TALLY, 4);
  p = await pausedAt("tally.ts:4"); await killAndCheck(ide, p, "while the window is paused");
  p = await pausedAt("tally.ts:4"); await ide.key(F10); await killAndCheck(ide, p, "right after a window step");
  await toggle(ide, TALLY, 4); await toggle(ide, LIB, 8);
  p = await pausedAt("lib.rs:8"); await killAndCheck(ide, p, "while Rust is paused");
  p = await pausedAt("lib.rs:8"); await toggle(ide, LIB, 8); await ide.key(F10); await killAndCheck(ide, p, "right after a Rust step");
  await toggle(ide, MAIN, 11);
  p = await pausedAt("main.tsx:11"); await toggle(ide, MAIN, 11); await toggle(ide, LIB, 8); await ide.key(F10); await killAndCheck(ide, p, "right after a window step that calls Rust");
  await toggle(ide, LIB, 8);
  // As soon as the program exists, and a moment later.
  for (const wait of [0, 100, 600]) {
    await ide.key(F5);
    const app = await ide.app.waitFor("the app exists", async () => { const [x] = await ide.programs(); return { done: Boolean(x), value: x }; }, 200_000, 5);
    await sleep(wait);
    const now = (await ide.programs())[0] ?? app;
    await killAndCheck(ide, now, `${wait} ms after the app appeared (${now.ports.length} ports then)`);
  }
  // An ordinary Stop and an ordinary exit say nothing about a dead debugger.
  const count = async () => (await ide.output()).match(/ended unexpectedly/g)?.length ?? 0;
  p = await go(); await stop(ide, p.ports, "ordinary Stop"); note("said after Stop", await count());
  p = await go(); await writeFile(at("src-tauri/exit-now"), ""); await ide.ended(); note("said after the app's own exit", await count());
  p = await go(); note("Debug works after all that", await snap(ide)); await stop(ide, p.ports, "final Stop");
});

const RUST = `use std::{process::Command, thread, time::Duration};

fn main() {
    let child = Command::new("sleep").arg("120").spawn().unwrap();
    println!("child {}", child.id());
    loop {
        thread::sleep(Duration::from_millis(100));
    }
}
`;
const CPP = `#include <chrono>
#include <cstdio>
#include <thread>
#include <unistd.h>
int main() {
    pid_t child = fork();
    if (child == 0) { execlp("sleep", "sleep", "120", (char*)nullptr); _exit(1); }
    std::printf("child %d\\n", child);
    std::fflush(stdout);
    for (;;) std::this_thread::sleep_for(std::chrono::milliseconds(100));
}
`;
for (const [name, files, config, pattern] of [
  ["rust", { "Cargo.toml": `[package]\nname = "frust"\nversion = "0.1.0"\nedition = "2021"\n`, "src/main.rs": RUST }, { language: "rust", method: "cargo", command: "cargo build" }, /\/debug\/frust$/],
  ["cpp", { "CMakeLists.txt": "cmake_minimum_required(VERSION 3.16)\nproject(fcpp CXX)\nadd_executable(fcpp main.cpp)\n", "main.cpp": CPP }, { language: "cpp", method: "cmake", command: "cmake --build build" }, /\/build\/(Debug\/)?fcpp$/],
]) {
  test(`f1plain: lldb-dap dies under a plain ${name} program with a child of its own`, only("f1plain"), async (t) => {
    const { cln } = await project(files, config);
    const ide = await start(t, `v-f1-${name}`, /\/(frust|fcpp)( |$)/);
    await openSolution(ide.app, cln, "lab");
    await ide.ed.open(...(name === "rust" ? ["src", "main.rs"] : ["main.cpp"]));
    await ide.key(F5);
    const child = Number(/child (\d+)/.exec(await ide.said(/child \d+/, 150_000))[1]);
    const [pid] = await anywhere(pattern);
    note("running", { program: pid, child });
    for (const x of await dap(ide)) process.kill(x, "SIGKILL");
    await sleep(3000);
    note(`${name} after lldb-dap killed`, { program: await anywhere(pattern), child: await describe(child), session: await snap(ide), said: /Craidd ended the program/.test(await ide.output()) });
    for (const x of [...await anywhere(pattern), child]) try { process.kill(x, "SIGKILL"); } catch {}
  });
}

const TARGET = `#include <stdio.h>
#include <sys/prctl.h>
#include <unistd.h>
int main(void) {
    prctl(PR_SET_PTRACER, PR_SET_PTRACER_ANY, 0, 0, 0); /* lets a debugger that is not the parent attach */
    for (int n = 0;; n++) { printf("%d\\n", n); fflush(stdout); usleep(100000); }
}
`;
test("attach: a process Craidd attached to is never ended", only("attach"), async (t) => {
  const { root, cln } = await project({ "target.c": TARGET }, { language: "cpp", method: "cmake", command: "cmake --build build" });
  execFileSync("gcc", ["-g", "-o", join(root, "attach-target"), join(root, "target.c")]);
  let ticks = 0;
  const target = spawn(join(root, "attach-target"), [], { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
  target.stdout.on("data", (d) => { ticks = Number(String(d).trim().split("\n").at(-1)); });
  t.after(() => target.kill("SIGKILL"));
  const ide = await start(t, "v-attach", /attach-target/);
  await openSolution(ide.app, cln, "lab");
  const birth = Number((await readFile(`/proc/${target.pid}/stat`, "utf8")).split(")").at(-1).trim().split(/\s+/)[19]);
  const look = async (what) => { const before = ticks; await sleep(1500); note(what, { alive: target.exitCode === null && target.signalCode === null, stillCounting: ticks > before, process: await describe(target.pid), session: await snap(ide), said: /Craidd ended the program|No target signal|Detach/i.exec(await ide.output())?.[0] ?? "" }); };
  const attach = async () => {
    await ide.app.invoke("attach_to_process", { requestSpec: { target: { pid: target.pid, birth }, adapter: "lldb", solutionPath: cln, breakpoints: [] } });
    await ide.app.waitFor("attached", async () => { const s = await ide.session(); return { done: /running|paused/.test(s.status ?? ""), value: s }; }, 30_000, 200);
    await sleep(2000);
    note("attached", { session: await snap(ide), tracer: (await describe(target.pid)).tracer, dap: await dap(ide) });
  };
  await attach(); await ide.key([SHIFT, F5]); await sleep(1500); await look("after Stop (detach)");
  await attach(); for (const x of await dap(ide)) process.kill(x, "SIGKILL"); await sleep(1500); await look("after lldb-dap killed while attached");
  await attach(); for (const x of await dap(ide)) process.kill(x, "SIGKILL"); await look("after lldb-dap killed a second time");
});

const PROFILES = `\n[profile.lean]\ninherits = "dev"\ndebug-assertions = false\n\n[profile.checked]\ninherits = "release"\ndebug-assertions = true\n`;
const CASES = [
  ["debug", { command: "cargo build" }],
  ["long", { command: "cargo build --release" }],
  ["short", { command: "cargo build -r" }],
  ["named", { command: "cargo build --profile release" }],
  ["equals", { command: "cargo build --profile=release" }],
  ["toolbar", { command: "cargo build", pick: true, extra: `profiles = ["debug", "release"]\n` }],
  ["lean", { command: "cargo build --profile lean", manifest: PROFILES }],
  ["checked", { command: "cargo build --profile checked", manifest: PROFILES }],
  ["devoff", { command: "cargo build", environment: { CARGO_PROFILE_DEV_DEBUG_ASSERTIONS: "false" } }],
  ["releaseon", { command: "cargo build --release", environment: { CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS: "true" } }],
  ["configon", { command: "cargo build --release --config profile.release.debug-assertions=true" }],
  ["rustflags", { command: "cargo build", environment: { RUSTFLAGS: "-C debug-assertions=off" } }],
];
for (const [what, options] of CASES) {
  test(`f2: ${what}`, only(`f2 ${what}`), async (t) => {
    const manifest = at("src-tauri/Cargo.toml"), before = await readFile(manifest, "utf8");
    t.after(() => writeFile(manifest, before));
    if (options.manifest) await writeFile(manifest, before + options.manifest);
    const ide = await setup(t, { name: `f2-${what}`, ...options });
    await ide.ed.open(...parts(MAIN));
    if (options.pick) {
      await ide.app.wd.click(await ide.app.wd.find("//button[contains(.,'Profile')]")); await sleep(400);
      await ide.app.wd.execute(`[...document.querySelectorAll("button, [role=option], [role=menuitem], li")].find((e) => e.textContent.trim() === "release")?.click();`); await sleep(600);
    }
    await ide.breakpoint(TALLY, 4);
    await ide.key(F5);
    const pid = await ide.app.waitFor("app", async () => { const [x] = await ownProcesses(ide.app, /\/target\/[^/]+\/app( |$)/); return { done: Boolean(x), value: x }; }, 400_000, 500);
    await sleep(8000);
    const environ = (await readFile(`/proc/${pid}/environ`, "utf8")).split("\0");
    const output = await ide.output();
    note(`${what}`, { command: options.command, env: options.environment ?? {}, built: (await readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0")[0].split("/target/")[1],
      variable: environ.some((v) => v.startsWith("WEBKIT_INSPECTOR_HTTP_SERVER=")), listening: listeners().filter((l) => l.pid === pid).length, at: await snap(ide),
      says: output.split("\n").find((l) => /without debug assertions|TypeScript too/.test(l))?.slice(0, 200) ?? "" });
    await ide.key([SHIFT, F5]); await ide.ended();
  });
}

test("small: the values reason, and a reload while paused", only("small"), async (t) => {
  const ide = await setup(t, { name: "small" });
  await ide.ed.open(...parts(MAIN));
  const reload = () => writeFile(at("src-tauri/reload"), "");
  await ide.breakpoint(TALLY, 4);
  await ide.key(F5); await ide.at("tally.ts:4", 200_000);
  await toggle(ide, TALLY, 4);
  note("threads", await windowThreads(ide));
  await toggle(ide, LIB, 13); await sleep(1500); await toggle(ide, LIB, 13);
  note("choose window while Rust paused", await choose(ide, "^Tauri window"));
  note("values reason, window was paused", { variables: flat(await ide.section("Variables")), stack: flat(await ide.section("Call stack")) });
  await shot(ide, "recheck-values-window-paused");
  await ide.key(F5); await sleep(1500); await ide.key(F5); await sleep(2000);
  note("both continued", await snap(ide));
  await toggle(ide, LIB, 13); await sleep(1500); await toggle(ide, LIB, 13);
  note("choose running window while Rust paused", await choose(ide, "^Tauri window"));
  await sleep(1000);
  note("values reason, window was running", { at: await snap(ide), variables: flat(await ide.section("Variables")), stack: flat(await ide.section("Call stack")), panel: flat(await ide.app.wd.execute("return [...document.querySelectorAll('div')].find((e) => e.textContent.trim() === 'Session')?.parentElement.parentElement.innerText ?? '';")), said: await tail(ide, 250) });
  await shot(ide, "recheck-values-window-running");
  await choose(ide, "^app, ID .*paused"); await ide.key(F5); await sleep(2000); note("continue", await snap(ide));
  for (const round of ["paused", "stepped"]) {
    await toggle(ide, TALLY, 4); await ide.at("tally.ts:4", 20_000); await toggle(ide, TALLY, 4);
    if (round === "stepped") { await ide.key(F10); await sleep(1000); }
    note(`${round}: before reload`, await snap(ide));
    await reload(); await sleep(5000);
    note(`${round}: after reload`, { at: await snap(ide), windows: await windowThreads(ide), variables: flat(await ide.section("Variables")), stack: flat(await ide.section("Call stack")) });
    await shot(ide, `recheck-reload-${round}`);
    const before = (await ide.output()).length;
    await toggle(ide, TALLY, 6); await sleep(3000);
    note(`${round}: a breakpoint in the reloaded page`, { at: await snap(ide), variables: flat(await ide.section("Variables")), said: flat((await ide.output()).slice(before)) });
    await toggle(ide, TALLY, 6); await ide.key(F5); await sleep(2000);
    note(`${round}: continue`, await snap(ide));
  }
  const p = await program(ide);
  await stop(ide, p.ports, "Stop");
});

test("names: two windows, one reloaded and the shown one closed while paused", only("names"), async (t) => {
  const ide = await setup(t, { windows: "two", name: "names" });
  await ide.ed.open(...parts(MAIN));
  await ide.key(F5); await running(ide);
  await ide.app.waitFor("two", async () => { const v = await windowThreads(ide); return { done: v.length === 2 && v.every((x) => /: /.test(x)), value: v }; }, 20_000, 1000);
  note("names", await windowThreads(ide));
  await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
  note("both hit", { at: await snap(ide), windows: await windowThreads(ide) });
  await shot(ide, "recheck-two-windows");
  note("choose main", await choose(ide, "^Tauri window: main"));
  await writeFile(at("src-tauri/reload"), ""); await sleep(5000);
  note("main reloaded while shown and paused: side is shown", { at: await snap(ide), windows: await windowThreads(ide), stack: flat(await ide.section("Call stack")) });
  await writeFile(at("src-tauri/close-side"), ""); await sleep(3000);
  note("side closed while shown and paused", { at: await snap(ide), windows: await windowThreads(ide), variables: flat(await ide.section("Variables")) });
  await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
  note("main still debugs", { at: await snap(ide), windows: await windowThreads(ide) });
  await ide.key(F5); await sleep(2000); note("continue", await snap(ide));
  const p = (await ide.programs())[0];
  await stop(ide, p.ports, "Stop");
});

const said = async (ide, from) => flat((await ide.output()).slice(from));
const look = async (ide) => ({ at: await snap(ide), thread: await selected(ide), stack: flat(await ide.section("Call stack")).slice(0, 90) });

test("contrun: Continue with a running window chosen while Rust is paused", only("contrun"), async (t) => {
  const ide = await setup(t, { name: "contrun" });
  await ide.ed.open(...parts(MAIN));
  await ide.key(F5); await running(ide);
  await toggle(ide, LIB, 13); await sleep(1500); await toggle(ide, LIB, 13);
  note("Rust paused", await look(ide));
  note("choose running window", await choose(ide, "^Tauri window"));
  note("chosen", await look(ide));
  for (const [what, key] of [["Continue", F5], ["Continue again", F5], ["Step over", F10]]) {
    const before = (await ide.output()).length;
    await ide.key(key); await sleep(2000);
    note(what, { ...await look(ide), said: await said(ide, before) });
  }
  await shot(ide, "recheck-continue-running-window");
  note("choose Rust again", await choose(ide, "^app, ID .*paused"));
  await ide.key(F5); await sleep(2500); note("Continue with Rust chosen", await look(ide));
  const p = await program(ide);
  await stop(ide, p.ports, "Stop");
});

for (const which of ["main", "side"]) {
  test(`otherstop: two paused windows, the shown one (${which}) reloaded`, only("otherstop"), async (t) => {
    if (which === "side") return t.skip("the reload flag reloads main only");
    for (const order of ["main chosen", "side chosen"]) {
      await t.test(order, async (t) => {
        const ide = await setup(t, { windows: "two", name: `otherstop-${order.split(" ")[0]}` });
        await ide.ed.open(...parts(MAIN));
        await ide.key(F5); await running(ide);
        await ide.app.waitFor("two named", async () => { const v = await windowThreads(ide); return { done: v.length === 2 && v.every((x) => /: /.test(x)), value: v }; }, 20_000, 1000);
        await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
        note("choose", await choose(ide, `^Tauri window: ${order.split(" ")[0]}`));
        await writeFile(at("src-tauri/reload"), ""); await sleep(6000);
        note("main reloaded", { ...await look(ide), windows: await windowThreads(ide) });
        await shot(ide, `recheck-other-stop-${order.split(" ")[0]}`);
        const before = (await ide.output()).length;
        await ide.key(F5); await sleep(2500); note("Continue", { ...await look(ide), windows: await windowThreads(ide), said: await said(ide, before) });
        note("choose side", await choose(ide, "^Tauri window: side"));
        note("side chosen", await look(ide));
        await ide.key(F5); await sleep(2500); note("Continue", { ...await look(ide), windows: await windowThreads(ide) });
        const p = (await ide.programs())[0];
        await stop(ide, p.ports, "Stop");
      });
    }
  });
}

test("recover: getting a stranded paused window back without Stop", only("recover"), async (t) => {
  const ide = await setup(t, { windows: "two", name: "recover" });
  await ide.ed.open(...parts(MAIN));
  await ide.key(F5); await running(ide);
  await ide.app.waitFor("two named", async () => { const v = await windowThreads(ide); return { done: v.length === 2 && v.every((x) => /: /.test(x)), value: v }; }, 20_000, 1000);
  await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
  await choose(ide, "^Tauri window: main");
  await writeFile(at("src-tauri/reload"), ""); await sleep(6000);
  note("stranded", { ...await look(ide), windows: await windowThreads(ide), buttons: await ide.app.wd.execute("return [...document.querySelectorAll('button[title]')].filter((b) => !b.disabled).map((b) => b.title).filter((x) => /Continue|Pause|Step|Stop|Debug/i.test(x));") });
  note("pause main from the list", await choose(ide, "^Tauri window: main.*pause this window"));
  await sleep(3000);
  note("then", { ...await look(ide), windows: await windowThreads(ide) });
  const before = (await ide.output()).length;
  await ide.key(F5); await sleep(3000);
  note("continue after that", { ...await look(ide), windows: await windowThreads(ide), said: await said(ide, before) });
  await ide.key(F5); await sleep(3000);
  note("continue again", { ...await look(ide), windows: await windowThreads(ide) });
  const p = (await ide.programs())[0];
  await stop(ide, p.ports, "Stop");
});

for (const action of ["reload main", "close side"]) {
  test(`stranded: ${action} while it is shown and both windows are paused`, only("stranded"), async (t) => {
    const which = action.split(" ")[1], other = which === "main" ? "side" : "main";
    const ide = await setup(t, { windows: "two", name: `stranded-${which}` });
    await ide.ed.open(...parts(MAIN));
    await ide.key(F5); await running(ide);
    await ide.app.waitFor("two named", async () => { const v = await windowThreads(ide); return { done: v.length === 2 && v.every((x) => /: /.test(x)), value: v }; }, 20_000, 1000);
    await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
    await choose(ide, `^Tauri window: ${which}`);
    const buttons = () => ide.app.wd.execute("return [...document.querySelectorAll('button[title]')].filter((b) => !b.disabled).map((b) => b.title).filter((x) => /Continue|Pause|Step|Stop|Debug/i.test(x));");
    note("before", { ...await look(ide), windows: await windowThreads(ide), buttons: await buttons() });
    await writeFile(at(`src-tauri/${which === "main" ? "reload" : "close-side"}`), ""); await sleep(6000);
    note("after", { ...await look(ide), windows: await windowThreads(ide), buttons: await buttons() });
    note("choose the paused window", await choose(ide, `^Tauri window: ${other}`));
    for (const [what, key] of [["F5", F5], ["F10", F10]]) { await ide.key(key); await sleep(2000); note(what, { ...await look(ide), windows: await windowThreads(ide), buttons: await buttons() }); }
    await shot(ide, `recheck-stranded-${which}`);
    await choose(ide, "^app, ID"); note("Rust thread chosen", { ...await look(ide), buttons: await buttons() });
    const p = (await ide.programs())[0];
    await stop(ide, p.ports, "Stop");
  });
}

for (const action of ["reload other", "close rust"]) {
  test(`stranded2: ${action}`, only("stranded2"), async (t) => {
    const ide = await setup(t, { windows: "two", name: `stranded2-${action.split(" ")[1]}` });
    await ide.ed.open(...parts(MAIN));
    await ide.key(F5); await running(ide);
    await ide.app.waitFor("two named", async () => { const v = await windowThreads(ide); return { done: v.length === 2 && v.every((x) => /: /.test(x)), value: v }; }, 20_000, 1000);
    await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
    await choose(ide, `^Tauri window: side`);
    note("before", { ...await look(ide), windows: await windowThreads(ide) });
    if (action === "reload other") {
      await writeFile(at("src-tauri/reload"), ""); await sleep(6000);
      note("main (not viewed) reloaded", { ...await look(ide), windows: await windowThreads(ide) });
      await ide.key(F5); await sleep(2000);
      note("F5", { ...await look(ide), windows: await windowThreads(ide) });
    } else {
      await writeFile(at("src-tauri/close-side"), ""); await sleep(5000);
      note("side closed", { ...await look(ide), windows: await windowThreads(ide) });
      note("choose a Rust thread", await choose(ide, "^app, ID .*pause to inspect"));
      await sleep(3000);
      note("after that", { ...await look(ide), windows: await windowThreads(ide) });
      for (const n of [1, 2]) { await ide.key(F5); await sleep(3000); note(`F5 number ${n}`, { ...await look(ide), windows: await windowThreads(ide) }); }
    }
    const p = (await ide.programs())[0];
    await stop(ide, p.ports, "Stop");
  });
}

for (const action of ["reload", "close"]) for (let n = 1; n <= 6; n++) {
  test(`count: ${action} ${n}`, only("count"), async (t) => {
    const which = action === "reload" ? "main" : "side";
    const ide = await setup(t, { windows: "two", name: `count-${action}-${n}` });
    await ide.ed.open(...parts(MAIN));
    await ide.key(F5); await running(ide);
    await ide.app.waitFor("two named", async () => { const v = await windowThreads(ide); return { done: v.length === 2 && v.every((x) => /: /.test(x)), value: v }; }, 20_000, 1000);
    await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
    await choose(ide, `^Tauri window: ${which}`);
    await writeFile(at(`src-tauri/${action === "reload" ? "reload" : "close-side"}`), ""); await sleep(6000);
    const windows = await windowThreads(ide), state = await ide.session();
    note(`${action} ${n}`, { session: state.status, pausedWindows: windows.filter((w) => /, paused/.test(w)).length, stranded: state.status === "running" && windows.some((w) => /, paused/.test(w)) });
    const p = (await ide.programs())[0];
    await stop(ide, p.ports, "Stop");
  });
}

// The same count on a build whose windows are named by number, so the viewed one is chosen by turns.
for (const action of ["reload", "close"]) for (let n = 1; n <= 12; n++) {
  test(`basecount: ${action} ${n}`, only("basecount"), async (t) => {
    const ide = await setup(t, { windows: "two", name: `base-${action}-${n}` });
    await ide.ed.open(...parts(MAIN));
    await ide.key(F5); await running(ide);
    await ide.app.waitFor("two", async () => { const v = await windowThreads(ide); return { done: v.length === 2, value: v }; }, 20_000, 1000);
    await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
    const viewed = n % 2 ? "Tauri window, ID" : "Tauri window 2, ID";
    await choose(ide, `^${viewed}`);
    await writeFile(at(`src-tauri/${action === "reload" ? "reload" : "close-side"}`), ""); await sleep(6000);
    const windows = await windowThreads(ide), state = await ide.session();
    const hit = !windows.some((w) => w.startsWith(viewed) && /, paused/.test(w));
    note(`${action} ${n}`, { viewedWasHit: hit, session: state.status, pausedWindows: windows.filter((w) => /, paused/.test(w)).length, stranded: state.status === "running" && windows.some((w) => /, paused/.test(w)) });
    const p = (await ide.programs())[0];
    await stop(ide, p.ports, "Stop");
  });
}

for (let n = 1; n <= 12; n++) {
  test(`rescue: the toolbar's Pause after a paused window is left behind ${n}`, only("rescue"), async (t) => {
    const action = n <= 8 ? "close" : "reload", which = action === "close" ? "side" : "main";
    const ide = await setup(t, { windows: "two", name: `rescue-${n}` });
    await ide.ed.open(...parts(MAIN));
    await ide.key(F5); await running(ide);
    await ide.app.waitFor("two named", async () => { const v = await windowThreads(ide); return { done: v.length === 2 && v.every((x) => /: /.test(x)), value: v }; }, 20_000, 1000);
    await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
    await choose(ide, `^Tauri window: ${which}`);
    await writeFile(at(`src-tauri/${action === "reload" ? "reload" : "close-side"}`), ""); await sleep(6000);
    const state = await ide.session();
    if (state.status !== "running") note(`${action} ${n}`, "not stranded this time");
    else {
      // The toolbar's own Pause, found by its icon.
      const pressed = await ide.app.wd.execute("const b=[...document.querySelectorAll('button')].find((x)=>x.textContent.trim()==='\\u23f8'); b?.click(); return b ? b.outerHTML.slice(0,120) : null;");
      await sleep(3000);
      note(`${action} ${n}: pressed`, { button: pressed, ...await look(ide), windows: await windowThreads(ide) });
      for (const k of [1, 2, 3]) { await ide.key(F5); await sleep(2500); note(`${action} ${n}: F5 number ${k}`, { ...await look(ide), windows: await windowThreads(ide) }); }
    }
    const p = (await ide.programs())[0];
    await stop(ide, p.ports, "Stop");
  });
}
