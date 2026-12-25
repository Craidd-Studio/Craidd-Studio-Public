// Debugging a Tauri app's Rust and its window together, in the real IDE.
// Opt-in: CRAIDD_TEST_TAURI_APP=<disposable copy of a wizard "Tauri + React" project with its node_modules,
// whose src/main.tsx is docs/feats/debugging/evidence/2026-12-23-typescript/prototype/main.tsx>.
// CRAIDD_TEST_TAURI_RELEASE=<that app's release build> also checks that it opens nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { openSolution, switchToLabel } from "./lib/harness.mjs";
import { ownProcesses, sleep } from "./lib/editor.mjs";
import { connects, start as startIde } from "./lib/debugger.mjs";
import { WebDriver } from "./lib/webdriver.mjs";

const ROOT = process.env.CRAIDD_TEST_TAURI_APP;
const RELEASE = process.env.CRAIDD_TEST_TAURI_RELEASE;
const options = { timeout: 170_000, skip: ROOT ? false : "set CRAIDD_TEST_TAURI_APP" };
const { F5, F9, F10, SHIFT, ENTER } = WebDriver.KEYS;
const APP = /\/debug\/app( |$)/;
const SCRIPT = ROOT && join(ROOT, "src/main.tsx");
/** How often the tests of two paused windows repeat; the order of messages differs each time. */
const ROUNDS = Number(process.env.CRAIDD_TEST_TAURI_ROUNDS ?? 3);
const portOf = (address) => Number(address.split(":").pop());

async function lab(t, command = "cargo build", kind = "debug", method = "cargo") {
  const original = await readFile(SCRIPT, "utf8");
  t.after(() => writeFile(SCRIPT, original));
  await writeFile(join(ROOT, "src-tauri/src-tauri.craidd"), `[project]\nname = "src-tauri"\nlanguage = "rust"\nroot = "."\nkind = "application"\n`);
  const cln = join(ROOT, "lab.cln");
  await writeFile(cln, `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["src-tauri/src-tauri.craidd"]\n${kind === "run" ? 'default_config = "Main"\n\n[[config]]\nname = "Main"\nkind = "run"\ntarget = "src-tauri/src-tauri.craidd"\n[config.slots]\nrun = "App"\n' : ""}\n[[config]]\nname = "App"\nkind = "${kind}"\ntarget = "src-tauri/src-tauri.craidd"\nmethod = "${method}"\n${method === "npm" ? 'cwd = "."\n' : ""}command = "${command}"\n`);
  return { cln, original };
}
const start = (t, name, environment, program = APP) => startIde(t, `debug-tauri-${name}`, program, environment);
const gone = (ide) => ide.app.waitFor("the app has ended", async () => { const value = await ide.programs(); return { done: value.length === 0, value }; }, 10_000, 50);

test("Rust and the window in one session: breakpoints, values, steps, an edit, and Stop ends both", { ...options, timeout: 400_000 }, async (t) => {
  const { cln, original } = await lab(t);
  const ide = await start(t, "both");
  await openSolution(ide.app, cln, "lab");
  await ide.breakpoint("src/main.tsx", 31); // Runs once, as the page loads.
  await ide.key(F5);
  await ide.at("main.tsx:31", 300_000); // The first test may have to build the whole app.
  const said = await ide.output();
  assert.match(said, /only this computer can reach \(127\.0\.0\.1:\d+\)/);
  await ide.breakpoint("src/main.tsx", 11);
  await ide.key(F5);
  await ide.at("main.tsx:11");
  assert.match(await ide.section("Call stack"), /total[\s\S]*main\.tsx:11[\s\S]*main\.tsx:22/);
  assert.match(await ide.section("Variables"), /item[\s\S]*name: "a", qty: 2/);
  await ide.app.wd.sendKeys(await ide.app.wd.find("//input[@placeholder='Add expression']"), "item.qty * 100" + ENTER);
  await ide.app.waitFor("watch", async () => { const value = await ide.section("Watch"); return { done: /200/.test(value), value }; }, 5_000, 50);
  await ide.ed.goTo("11:14");
  assert.match(await ide.ed.hover(), /item/);
  await ide.app.wd.keys(WebDriver.KEYS.ESCAPE);
  await ide.app.screenshot("window-paused");
  await ide.key(F10);
  await ide.at("main.tsx:10");

  // Rust, while the window is paused: it stops once the window calls it, and neither stays stuck.
  await ide.ed.open("src-tauri", "src", "lib.rs");
  await ide.ed.goTo("2"); await ide.app.wd.keys(F9);
  await ide.ed.open("src", "main.tsx");
  await ide.ed.goTo("11"); await ide.app.wd.keys(F9); // Off again.
  await ide.key(F5);
  await ide.at("lib.rs:2");
  assert.match(await ide.section("Call stack"), /greet/);
  await ide.app.screenshot("rust-paused");
  await ide.ed.open("src-tauri", "src", "lib.rs");
  await ide.ed.goTo("2"); await ide.app.wd.keys(F9);
  await ide.breakpoint("src/main.tsx", 24);
  await ide.key(F5);
  await ide.at("main.tsx:24");
  await ide.ed.goTo("24"); await ide.app.wd.keys(F9);
  await ide.key(F5);

  // Another program edits the file; the breakpoint moves with the reloaded code.
  await writeFile(SCRIPT, `// one\n// two\n${original}`);
  await sleep(2500);
  await ide.breakpoint("src/main.tsx", 13);
  await ide.at("main.tsx:13");
  assert.match(await ide.section("Variables"), /sum/);

  const [{ ports }] = await ide.programs();
  assert.equal(ports.length, 2, "the inspector and WebKit's own hub behind it");
  const outside = Object.values(networkInterfaces()).flat().filter((item) => item.family === "IPv4" && !item.internal).map((item) => item.address);
  for (const address of ports) {
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    for (const host of outside) assert.equal(await connects(host, portOf(address)), false);
  }
  await ide.key([SHIFT, F5]);
  await ide.ended();
  await gone(ide);
  for (const address of ports) assert.equal(await connects("127.0.0.1", portOf(address)), false, "closed with the session");

  // And again: the window paused by itself, then stopped while everything runs.
  await ide.ed.goTo("13"); await ide.app.wd.keys(F9);
  await ide.ed.open("src", "main.tsx");
  await ide.key(F5);
  await ide.app.waitFor("running again", async () => { const [program] = await ide.programs(); return { done: (await ide.session()).status === "running" && program?.ports.length === 2, value: program }; }, 60_000, 100);
  await ide.app.wd.click(await ide.app.wd.find("//button[@aria-haspopup='dialog' and contains(@aria-label,'hreads')]"));
  await ide.app.wd.click(await ide.app.wd.find("//button[contains(@aria-label,'pause this window')]"));
  await ide.app.waitFor("the window pauses", async () => { const value = await ide.session(); return { done: value.status === "paused" && /^main\.tsx:/.test(value.where) && value.reason === "pause", value }; }, 10_000, 50);
  await ide.app.screenshot("window-paused-by-hand");
  await ide.app.wd.keys(WebDriver.KEYS.ESCAPE);
  await ide.app.wd.execute("document.querySelector('.fixed.inset-0.z-40')?.click();");
  await ide.key(F5);
  await ide.app.waitFor("running", async () => { const value = await ide.session(); return { done: value.status === "running", value }; }, 10_000, 50);
  await ide.key([SHIFT, F5]);
  await gone(ide);
});

test("two Craidd windows debug the app at once; Stop in one leaves the other stepping", options, async (t) => {
  const { cln } = await lab(t);
  const ide = await start(t, "linked");
  const labels = [];
  for (let n = 0; n < 2; n += 1) { labels.push(await openSolution(ide.app, cln, "lab")); await ide.ed.open("src", "main.tsx"); }
  for (const label of labels) {
    await switchToLabel(ide.app, label);
    await ide.key(F5);
    await ide.said(/only this computer can reach/, 90_000);
  }
  const both = await ide.programs();
  const servers = await frontend(ide);
  assert.equal(new Set(both.flatMap(({ ports }) => ports)).size, 4, "ports of their own");
  await ide.breakpoint("src/main.tsx", 11); // Belongs to the second window.
  await ide.at("main.tsx:11");
  await switchToLabel(ide.app, labels[0]);
  assert.equal((await ide.session()).status, "running");
  await ide.key([SHIFT, F5]);
  await ide.app.waitFor("one app left", async () => { const value = await ide.programs(); return { done: value.length === 1, value }; }, 10_000, 50);
  await switchToLabel(ide.app, labels[1]);
  await ide.key(F10);
  await ide.at("main.tsx:10");
  assert.deepEqual([await frontend(ide), await served()], [servers, true], "the one server is still shared");
  await ide.app.screenshot("two-windows");
  await switchToLabel(ide.app, labels[0]);
  await ide.app.invoke("close_linked_window", { targetLabel: labels[1] });
  await gone(ide);
  await until("the last one to stop ends the server", async () => !servers.some(alive) && !await served());
});

test("the app ending on its own ends the session and closes the port", options, async (t) => {
  const { cln } = await lab(t);
  const ide = await start(t, "ends");
  await openSolution(ide.app, cln, "lab");
  await ide.ed.open("src", "main.tsx");
  await ide.key(F5);
  await ide.said(/only this computer can reach/, 90_000);
  const [{ pid, ports }] = await ide.programs();
  process.kill(pid, "SIGKILL"); // Started by this test.
  await ide.ended();
  await gone(ide);
  for (const address of ports) assert.equal(await connects("127.0.0.1", portOf(address)), false);
});

for (const [what, environment, adapter] of [["the app runs", {}], ["the window is paused", {}], ["Craidd's adapter dies with it", {}, true],
  ["only Rust is debugged", { CRAIDD_DEBUG_WINDOW: "0" }]]) {
  test(`lldb-dap dying ends the app and closes its ports: ${what}`, options, async (t) => {
    const { cln } = await lab(t);
    const ide = await start(t, "lldb-dies", environment);
    await openSolution(ide.app, cln, "lab");
    if (what === "the window is paused") await ide.breakpoint("src/main.tsx", 11);
    else await ide.ed.open("src", "main.tsx");
    await ide.key(F5);
    if (what === "the window is paused") await ide.at("main.tsx:11", 90_000);
    const expected = environment.CRAIDD_DEBUG_WINDOW ? 0 : 2;
    const [{ ports }] = await ide.app.waitFor("the app runs", async () => { const value = await ide.programs(); return { done: value[0]?.ports.length === expected && /paused|running/.test((await ide.session()).status), value }; }, 90_000, 100);
    await sleep(1000);
    const victims = [...await ownProcesses(ide.app, /^\S*lldb-dap(-\d+)?( |$)/), ...adapter ? await ownProcesses(ide.app, /CRAIDD_NODE_DEBUG_ADAPTER/) : []];
    assert.equal(victims.length, adapter ? 2 : 1);
    // Listed first: once orphaned, the app is no longer under this IDE.
    const app = await ide.programs();
    assert.equal(app.length, 1);
    t.after(() => { for (const { pid } of app) try { process.kill(pid, "SIGKILL"); } catch { /* It has ended, as it should. */ } });
    for (const pid of victims) process.kill(pid, "SIGKILL"); // Only processes under this test's own IDE.
    await ide.app.waitFor("the app has ended", async () => ({ done: app.every(({ pid }) => !existsSync(`/proc/${pid}`)) }), 8_000, 50);
    await ide.ended();
    for (const address of ports) assert.equal(await connects("127.0.0.1", portOf(address)), false);
  });
}

test("a release build made by the command opens nothing, and still debugs Rust", { ...options, timeout: 400_000 }, async (t) => {
  for (const command of ["cargo build --release", "cargo build -r", "cargo build --profile release"]) {
    await t.test(command, { timeout: 200_000 }, async (t) => {
      const { cln } = await lab(t, command);
      const ide = await start(t, "release-command", {}, /\/release\/app( |$)/);
      await openSolution(ide.app, cln, "lab");
      await ide.ed.open("src", "main.tsx");
      await ide.key(F5);
      await ide.app.waitFor("the app runs", async () => { const value = await ide.programs(); return { done: value.length === 1 && (await ide.session()).status === "running", value }; }, 180_000, 100);
      await sleep(4000);
      assert.deepEqual((await ide.programs()).flatMap(({ ports }) => ports), []);
      assert.match(await ide.output(), /Debugging Rust only, not the window's TypeScript: .*release build/);
      await ide.key([SHIFT, F5]);
      await gone(ide);
    });
  }
});

test("while Rust is paused, a paused window says why it has no values, and is named after itself", options, async (t) => {
  const { cln } = await lab(t);
  // A Rust thread that goes on while the window is paused, so that both can be.
  const library = join(ROOT, "src-tauri/src/lib.rs");
  const rust = await readFile(library, "utf8");
  t.after(() => writeFile(library, rust));
  const beat = rust.trimEnd().split("\n").length + 2;
  await writeFile(library, `${rust.trimEnd().replace("tauri::Builder", "std::thread::spawn(|| loop { std::thread::sleep(std::time::Duration::from_millis(300)); beat(); });\n    tauri::Builder")}\nfn beat() {\n    std::hint::black_box(1);\n}\n`);
  const ide = await start(t, "names");
  await openSolution(ide.app, cln, "lab");
  await ide.breakpoint("src/main.tsx", 23);
  await ide.key(F5);
  await ide.at("main.tsx:23", 90_000);
  await ide.ed.open("src-tauri", "src", "lib.rs");
  await ide.ed.goTo(beat + 1); await ide.app.wd.keys(F9);
  await ide.at(`lib.rs:${beat + 1}`);
  const choose = async (label) => {
    await ide.app.wd.click(await ide.app.wd.find("//button[@aria-haspopup='dialog' and contains(@aria-label,'hreads')]"));
    await ide.app.waitFor(label, async () => { const value = await ide.app.wd.execute(`return [...document.querySelectorAll("button[aria-label*=', ID ']")].map((b) => b.getAttribute("aria-label")).filter((x) => /^Tauri/.test(x));`); return { done: value.some((item) => item.startsWith(label)), value }; }, 5_000, 100);
    await ide.app.wd.click(await ide.app.wd.find(`//button[starts-with(@aria-label,'${label}')]`));
    await ide.app.wd.execute("document.querySelector('.fixed.inset-0.z-40')?.click();");
  };
  await choose("Tauri window: main,");
  await ide.app.waitFor("the reason", async () => { const value = await ide.section("Variables"); return { done: /Rust is paused, and the window can only answer while Rust runs/.test(value), value }; }, 5_000, 50);
  assert.match(await ide.section("Call stack"), /main\.tsx:23/);
  await ide.app.screenshot("window-while-rust-paused");
});

/** Rust code that reloads, closes and opens windows, and runs a beat, when a test leaves a file for it. */
const windowsLibrary = (flags) => `#[tauri::command]
fn greet() -> String { "Hello from Rust!".into() }
fn beat() {
    std::hint::black_box(1);
}
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![greet])
        .setup(|app| {
            use tauri::Manager;
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_millis(100));
                let told = |name: &str| std::fs::remove_file(std::path::Path::new(${JSON.stringify(flags)}).join(name)).is_ok();
                if told("beat") { beat(); }
                // Answers from a page become JavaScript values in this process, so it soon has garbage to collect.
                if std::path::Path::new(${JSON.stringify(flags)}).join("litter").exists() { if let Some(window) = handle.get_webview_window("main") {
                    for _ in 0..100 { let _ = window.eval_with_callback("'x'.repeat(20000)", |_| {}); }
                } }
                if told("open") { let _ = tauri::WebviewWindowBuilder::new(&handle, "side", tauri::WebviewUrl::default()).inner_size(400.0, 300.0).build(); }
                if told("close") { if let Some(window) = handle.get_webview_window("side") { let _ = window.destroy(); } }
                if told("reload") { if let Some(mut window) = handle.get_webview_window("side") { if let Ok(url) = window.url() { let _ = window.navigate(url); } } }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the application");
}
`;

/** The app with a second window, "side", and what the tests below ask of its threads. */
async function twoWindows(t, name) {
  const { cln } = await lab(t);
  const flags = await mkdtemp(join(tmpdir(), "window-flags-"));
  const library = join(ROOT, "src-tauri/src/lib.rs");
  const rust = await readFile(library, "utf8");
  t.after(async () => { await writeFile(library, rust); await rm(flags, { recursive: true, force: true }); });
  await writeFile(library, windowsLibrary(flags));
  const ide = { ...await start(t, name), flags };
  await openSolution(ide.app, cln, "lab");
  await ide.ed.open("src", "main.tsx");
  await ide.key(F5);
  await ide.said(/only this computer can reach/, 90_000);
  const threads = async (choose) => {
    await ide.app.wd.click(await ide.app.wd.find("//button[@aria-haspopup='dialog' and contains(@aria-label,'hreads')]"));
    await sleep(100);
    const list = await ide.app.wd.execute(`const all = [...document.querySelectorAll("button[aria-label*=', ID ']")]; const list = all.map((b) => b.getAttribute("aria-label")).filter((x) => /^Tauri/.test(x)); if (arguments[0]) all.find((b) => b.getAttribute("aria-label").startsWith(arguments[0])).click(); return list;`, [choose ?? null]);
    await ide.app.wd.execute("document.querySelector('.fixed.inset-0.z-40')?.click();");
    return list;
  };
  return { ide, threads,
    tell: (what) => writeFile(join(flags, what), ""),
    windows: (what, test) => ide.app.waitFor(what, async () => { const value = await threads(); return { done: test(value), value: { value, session: await ide.session() } }; }, 15_000, 100),
    session: (what, test) => ide.app.waitFor(what, async () => { const value = await ide.session(); return { done: test(value), value }; }, 10_000, 50),
  };
}
const paused = (list) => list.filter((label) => /, paused/.test(label));
const listed = async (ide) => /Breakpoints · (\d+)/i.exec(await ide.app.wd.execute("return document.body.innerText;"))?.[1];
const bothNamed = (list) => list.length === 2 && list.every((label) => /: (main|side),/.test(label));

for (const action of ["reload", "close", "continue"]) {
  test(`two windows are paused and the viewed one ${action}s: the other is shown, and Continue works`, { ...options, timeout: 170_000 + ROUNDS * 20_000 }, async (t) => {
    const { ide, threads, tell, windows } = await twoWindows(t, `two-${action}`);
    const failed = [];
    for (let round = 1; round <= ROUNDS; round += 1) {
      if (round === 1 || action === "close") await tell("open");
      await windows("both windows", bothNamed);
      await ide.breakpoint("src/main.tsx", 11);
      await windows("both paused", (list) => paused(list).length === 2);
      await ide.front(); await ide.ed.goTo("11"); await ide.app.wd.keys(F9); // Off again, so that a reloaded window runs on.
      await ide.app.waitFor("the breakpoint is off", async () => { const value = await listed(ide); return { done: value === "0", value }; }, 5_000, 50);
      await threads("Tauri window: side,");
      if (action === "continue") await ide.key(F5); else await tell(action);
      await windows(`side after ${action}`, (list) => paused(list).length === 1 && paused(list)[0].startsWith("Tauri window: main,"));
      await sleep(1500);
      const session = await ide.session();
      if (session.status !== "paused" || session.where !== "main.tsx:11") { failed.push({ round, ...session }); break; }
      await ide.key(F5);
      try { await windows("all run", (list) => !paused(list).length); }
      catch (error) {
        // Seen once in about 110 rounds of "close". This tells a lost key, a breakpoint that was hit
        // again and a Continue that never took effect apart: what is listed, and what more keys do.
        const look = async (what) => t.diagnostic(`round ${round}, ${what}: ${JSON.stringify({ session: await ide.session(), threads: await threads(),
          breakpoints: await listed(ide), hasFocus: await ide.app.wd.execute("return document.hasFocus();"), output: (await ide.output()).slice(-600) })}`);
        await look("stuck");
        await ide.app.screenshot("stuck");
        for (let n = 1; n <= 3; n += 1) { await ide.key(F5); await sleep(1500); await look(`after extra F5 number ${n}`); }
        throw error;
      }
      assert.equal((await ide.session()).status, "running");
      t.diagnostic(`${action}: round ${round} of ${ROUNDS}`);
    }
    assert.deepEqual(failed, []);
    await ide.key([SHIFT, F5]);
    await gone(ide);
  });
}

test("one paused window reloads or closes, by itself and with Rust paused as well", { ...options, timeout: 240_000 }, async (t) => {
  const { ide, threads, tell, windows, session } = await twoWindows(t, "one-paused");
  for (const action of ["reload", "close"]) for (const rustToo of [false, true]) {
    if (action === "close" || !rustToo) await tell("open"); // Does nothing if it is open.
    await windows("both windows", bothNamed);
    await threads("Tauri window: side,"); // Pauses it, as it runs.
    await session("side paused", ({ status, reason }) => status === "paused" && reason === "pause");
    if (rustToo) {
      await ide.breakpoint("src-tauri/src/lib.rs", 4);
      await sleep(1500); // LLDB sets it in a running program in its own time.
      await tell("beat");
      await ide.at("lib.rs:4");
      await ide.ed.goTo("4"); await ide.app.wd.keys(F9);
      await threads("Tauri window: main,");
      await ide.key(F5);
      await ide.said(/this window is not paused, Rust is: choose ".+ #\d+" in Threads to continue it/);
      await tell(action); // The app does this once Rust runs.
      assert.equal((await ide.session()).status, "paused");
      await threads("app,");
      await ide.key(F5);
    } else await tell(action);
    await windows(`side after ${action}`, (list) => !paused(list).length);
    await session("running", ({ status }) => status === "running");
    await sleep(1000);
    assert.equal((await ide.session()).status, "running", `${action}, Rust paused: ${rustToo}`);
  }
  // Nothing is stuck: a breakpoint still stops both sides.
  await ide.breakpoint("src/main.tsx", 11);
  await ide.at("main.tsx:11");
  await ide.key([SHIFT, F5]);
  await gone(ide);
});

/** WebKit's own threads for garbage collection, which start with the first one. */
const collectors = (pid) => readdirSync(`/proc/${pid}/task`).filter((id) => { try { return /HeapHelper|ollector/.test(readFileSync(`/proc/${pid}/task/${id}/comm`, "utf8")); } catch { return false; } }).length;
const signalled = (ide) => ide.app.waitFor("stopped on the signal", async () => { const value = await ide.session(); return { done: value.status === "paused" && /signal SIGUSR1/.test(`${value.where} ${value.reason}`), value }; }, 10_000, 50);

test("WebKit's garbage collection does not stop Rust in 45 reloads, and a SIGUSR1 meant for the app still does", { ...options, timeout: 300_000 }, async (t) => {
  const { ide, tell, windows } = await twoWindows(t, "collects");
  await tell("open");
  await windows("both windows", bothNamed);
  const [{ pid }] = await ide.programs();
  await tell("litter");
  for (let round = 1; round <= 45; round += 1) {
    await tell("reload");
    await sleep(1000);
    assert.deepEqual([round, (await ide.session()).status], [round, "running"]);
    assert.equal(existsSync(join(ide.flags, "reload")), false, `the app took reload ${round}`);
  }
  assert.ok(collectors(pid) > 0, "there was garbage collection");
  assert.match(readFileSync(`/proc/${pid}/environ`, "utf8"), /JSC_SIGNAL_FOR_GC=63/);
  assert.doesNotMatch(await ide.output(), /invalid option/); // WebKit's complaint about that setting.
  process.kill(pid, "SIGUSR1"); // Started by this test.
  await signalled(ide);
  await ide.app.screenshot("signal-named");
  await ide.key(F5); // The app gets it, and has no handler.
  await gone(ide);
  await ide.ended();
});

for (const [language, method, command, files] of [
  ["rust", "cargo", "cargo build", { "Cargo.toml": '[package]\nname = "signals"\nversion = "0.1.0"\nedition = "2021"\n\n[workspace]\n', "src/main.rs": "fn main() {\n    loop { std::thread::sleep(std::time::Duration::from_millis(50)); }\n}\n" }],
  ["cpp", "cmake", "cmake --build build", { "CMakeLists.txt": "cmake_minimum_required(VERSION 3.16)\nproject(signals CXX)\nadd_executable(signals src/main.cpp)\n", "src/main.cpp": "#include <unistd.h>\nint main() {\n  for (;;) usleep(50000);\n}\n" }],
]) {
  test(`a plain ${language} program stops on SIGUSR1, which is named, and then gets it`, options, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "signals-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "src"));
    for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
    await writeFile(join(root, "App.craidd"), `[project]\nname = "App"\nlanguage = "${language}"\nroot = "."\nkind = "application"\n`);
    await writeFile(join(root, "lab.cln"), `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["App.craidd"]\n\n[[config]]\nname = "App"\nkind = "debug"\ntarget = "App.craidd"\nmethod = "${method}"\ncommand = "${command}"\n`);
    const ide = await start(t, `signals-${language}`, {}, /\/signals( |$)/);
    await openSolution(ide.app, join(root, "lab.cln"), "lab");
    await ide.ed.open("src", language === "rust" ? "main.rs" : "main.cpp");
    await ide.key(F5);
    const pid = await ide.app.waitFor("it runs", async () => { const value = (await ide.programs())[0]?.pid; return { done: !!value && (await ide.session()).status === "running", value }; }, 90_000, 100);
    assert.doesNotMatch(readFileSync(`/proc/${pid}/environ`, "utf8"), /JSC_SIGNAL_FOR_GC/);
    process.kill(pid, "SIGUSR1"); // Started by this test.
    await signalled(ide);
    await ide.key(F5);
    await gone(ide);
    await ide.ended();
  });
}

for (const answers of [true, false]) {
  test(`an LLDB that has not answered after 15 s is waited for: ${answers ? "it answers after 20 s" : "it never does, and Stop leaves nothing"}`, options, async (t) => {
    await free();
    const { cln } = await lab(t);
    const folder = await mkdtemp(join(tmpdir(), "late-lldb-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const real = execFileSync("sh", ["-c", "command -v lldb-dap"], { encoding: "utf8" }).trim();
    await writeFile(join(folder, "lldb-dap"), `#!/bin/sh\n${answers ? `sleep 20; exec '${real}'` : "sleep 600 & wait"}\n`);
    await chmod(join(folder, "lldb-dap"), 0o755);
    const ide = await start(t, answers ? "late-lldb" : "stuck-lldb");
    await openSolution(ide.app, cln, "lab");
    await ide.app.invoke("set_tool_default", { language: "rust", role: "debugger", path: join(folder, "lldb-dap") });
    await ide.breakpoint("src/main.tsx", 11);
    await ide.key(F5);
    await ide.said(/is still starting after 15 seconds/, 90_000);
    await ide.app.screenshot("still-starting");
    if (answers) await ide.at("main.tsx:11", 60_000);
    const parts = await ownProcesses(ide.app, /lldb-dap|sleep 600|CRAIDD_NODE_DEBUG_ADAPTER|CRAIDD_LLDB_DAP|npm run dev|vite/);
    assert.ok(parts.length >= 4, `the adapter, LLDB or its stand-in, and the server: ${parts.length}`);
    await ide.key([SHIFT, F5]);
    await gone(ide);
    await ide.ended();
    await until("everything has ended", async () => !parts.some(alive) && !await served(), 10_000);
  });
}

test("without a usable Node, Rust is still debugged and the reason is shown", options, async (t) => {
  const { cln } = await lab(t);
  const folder = await mkdtemp(join(tmpdir(), "old-node-"));
  await writeFile(join(folder, "node"), "#!/bin/sh\necho v20.19.1\n");
  await chmod(join(folder, "node"), 0o755);
  const ide = await start(t, "old-node");
  await openSolution(ide.app, cln, "lab");
  await ide.app.invoke("set_tool_default", { language: "typescript", role: "runtime", path: join(folder, "node") });
  await ide.ed.open("src-tauri", "src", "lib.rs");
  await ide.ed.goTo("2"); await ide.app.wd.keys(F9);
  await ide.key(F5);
  await ide.at("lib.rs:2", 90_000);
  assert.match(await ide.output(), /Debugging Rust only, not the window's TypeScript: .*20\.19/);
  await ide.key([SHIFT, F5]);
  await gone(ide);
});

/** The frontend server: every process of `npm run dev` under this IDE, and whether its port answers. */
const DEV_PORT = ROOT && Number(new URL(JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8")).build.devUrl).port);
const frontend = (ide) => ownProcesses(ide.app, /npm run dev|vite/);
const alive = (pid) => { try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return false; } };
const pressRun = async (ide) => ide.app.wd.click(await ide.app.wd.find("//button[starts-with(@title,'Run') or starts-with(@aria-label,'Run')]"));

const served = () => connects("127.0.0.1", DEV_PORT);
const free = () => until("the port is free", async () => !await served());
async function until(what, probe, ms = 5_000) {
  for (const deadline = Date.now() + ms; !await probe(); await sleep(50)) if (Date.now() > deadline) assert.fail(`Not so after ${ms} ms: ${what}`);
}

for (const [what, run, helpers] of [["the app is being debugged"], ["its supervisor is killed with it", false, true], ["its supervisor is killed with it, in Run Dev", true, true], ["the window is paused"], ["the server is starting"], ["Run Dev is running", true]]) {
  test(`Craidd killed outright takes the frontend server and its port along: ${what}`, options, async (t) => {
    await free();
    const { cln } = run ? await lab(t, "npm run tauri dev", "run", "npm") : await lab(t);
    const ide = await start(t, "killed");
    await openSolution(ide.app, cln, "lab");
    if (what === "the window is paused") await ide.breakpoint("src/main.tsx", 11);
    else await ide.ed.open("src", "main.tsx");
    if (run) await pressRun(ide); else await ide.key(F5);
    if (what === "the server is starting") await ide.app.waitFor("npm", async () => ({ done: (await frontend(ide)).length > 0 }), 90_000, 10);
    else if (what === "the window is paused") await ide.at("main.tsx:11", 90_000);
    else await ide.app.waitFor("the app runs", async () => ({ done: (await ide.programs()).length > 0 }), 150_000, 100);
    if (what !== "the server is starting") await sleep(1500);
    // Without the supervisor a program from Run stays, as any other does; a debugged one ends with its debugger.
    const servers = await frontend(ide);
    assert.ok(servers.length > 0);
    const processes = [...servers, ...helpers && run ? [] : (await ide.programs()).map(({ pid }) => pid)];
    const started = [...processes, ...(await ide.programs()).map(({ pid }) => pid)];
    t.after(() => { for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL"); }); // All started by this test.
    const { pid } = await ide.app.hostIdentity();
    const supervisor = await ownProcesses(ide.app, /--craidd-process-supervisor/);
    assert.equal(supervisor.length, 1);
    ide.app.crashed = true;
    // The Craidd this test started; with its helper, as `pkill -KILL craidd-studio` does.
    for (const victim of [...helpers ? supervisor : [], pid]) process.kill(victim, "SIGKILL");
    await ide.app.waitFor("server, app and port are gone", async () => {
      const value = { alive: processes.filter(alive), port: await served() };
      return { done: !value.alive.length && !value.port, value };
    }, 5_000, 50);
  });
}

test("a server that was already there, such as one started by hand, is used and never stopped", options, async (t) => {
  await free();
  const { cln } = await lab(t);
  const own = spawn("npm", ["run", "dev"], { cwd: ROOT, detached: true, stdio: "ignore" });
  t.after(async () => { try { process.kill(-own.pid, "SIGTERM"); } catch { /* The check failed: it has ended. */ } await free(); });
  await until("it serves", served, 15_000);
  const ide = await start(t, "by-hand");
  await openSolution(ide.app, cln, "lab");
  await ide.ed.open("src", "main.tsx");
  await ide.key(F5);
  await ide.said(/Reusing frontend[\s\S]*only this computer can reach/, 90_000);
  assert.deepEqual(await frontend(ide), [], "no second server");
  await ide.key([SHIFT, F5]);
  await gone(ide);
  await sleep(2000);
  assert.ok(await served(), "after Stop");
  await ide.key(F5);
  await ide.app.waitFor("the app runs", async () => ({ done: (await ide.programs()).length > 0 }), 90_000, 100);
  const { pid } = await ide.app.hostIdentity();
  const helpers = await ownProcesses(ide.app, /--craidd-process-supervisor/);
  ide.app.crashed = true;
  for (const victim of [...helpers, pid]) process.kill(victim, "SIGKILL"); // Started by this test.
  await sleep(3000);
  assert.ok(await served(), "after Craidd was killed");
});

test("a normal exit while debugging ends the frontend server", options, async (t) => {
  await free();
  const { cln } = await lab(t);
  const ide = await start(t, "exit");
  await openSolution(ide.app, cln, "lab");
  await ide.ed.open("src", "main.tsx");
  await ide.key(F5);
  await ide.said(/only this computer can reach/, 90_000);
  const processes = await frontend(ide);
  assert.ok(processes.length > 0);
  await ide.app.wd.execute(`window.dispatchEvent(new CustomEvent("craidd:exit-scope", { detail: "ide" }));`);
  ide.app.crashed = true; // It leaves no page to close.
  await ide.app.waitFor("exit confirmed", async () => ({ done: await ide.app.wd.execute(`const button = [...document.querySelectorAll("button")].find((el) => /^(Close|Exit|Stop and (close|exit))$/i.test(el.textContent.trim()) && !el.disabled); button?.click(); return !!button;`) }), 15_000);
  await until("server and port are gone", async () => !processes.some(alive) && !await served(), 10_000);
});

test("a normal Run opens nothing", options, async (t) => {
  const { cln } = await lab(t, "npm run tauri dev", "run", "npm");
  const ide = await start(t, "run");
  await openSolution(ide.app, cln, "lab");
  await ide.ed.open("src", "main.tsx");
  await ide.app.wd.click(await ide.app.wd.find("//button[starts-with(@title,'Run') or starts-with(@aria-label,'Run')]"));
  await ide.app.waitFor("the app runs", async () => { const value = await ide.programs(); return { done: value.length > 0, value }; }, 150_000, 100);
  assert.ok((await frontend(ide)).length > 0, "with its frontend server, as `tauri dev`");
  await sleep(4000);
  assert.deepEqual((await ide.programs()).flatMap(({ ports }) => ports), []);
  await ide.app.screenshot("run");
});

test("Debug told to leave the window alone opens nothing, and still debugs Rust", options, async (t) => {
  const { cln } = await lab(t);
  const ide = await start(t, "rust-only", { CRAIDD_DEBUG_WINDOW: "0" });
  await openSolution(ide.app, cln, "lab");
  await ide.ed.open("src-tauri", "src", "lib.rs");
  await ide.ed.goTo("2"); await ide.app.wd.keys(F9);
  await ide.key(F5);
  await ide.at("lib.rs:2", 90_000);
  assert.deepEqual((await ide.programs()).flatMap(({ ports }) => ports), []);
  await ide.key([SHIFT, F5]);
  await gone(ide);
});

test("a release build opens nothing", { ...options, skip: options.skip || (RELEASE ? false : "set CRAIDD_TEST_TAURI_RELEASE") }, async (t) => {
  const child = spawn(RELEASE, [], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  await sleep(4000);
  assert.equal(child.exitCode, null, "it runs");
  assert.doesNotMatch(execFileSync("ss", ["-ltnpH"], { encoding: "utf8" }), new RegExp(`pid=${child.pid},`));
});
