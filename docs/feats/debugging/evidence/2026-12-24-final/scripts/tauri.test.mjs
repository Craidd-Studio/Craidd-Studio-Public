// Rust and a Tauri window in one session, with my own window and Rust code, in the real IDE.
// TW is a disposable copy of a wizard Tauri project on its own port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, readdir, rm, mkdtemp, chmod, copyFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { note, flat, watch, condition, pause, click, status, ownListeners, listeners, shot, openSolution, ownProcesses, switchToLabel, connects, start, sleep, F5, F9, F10, F11, SHIFT, ESCAPE, ENTER, WebDriver } from "./lib.mjs";
const { CONTROL } = WebDriver.KEYS;
import { browserTries, handshake } from "./web.mjs";

const TW = process.env.TW;
const APP = /\/debug\/app( |$)/;
const VITE = 1461;
const only = (name) => ({ timeout: 420_000, skip: process.env.ONLY && !name.match(process.env.ONLY) ? true : false });
const at = (p) => join(TW, p);
const LIB = "src-tauri/src/lib.rs", MAIN = "src/main.tsx", TALLY = "src/tally.ts";

async function setup(t, { windows = "one", kind = "debug", method = "cargo", command = "cargo build", name, environment, extra = "" } = {}) {
  const originals = await Promise.all([MAIN, TALLY, LIB].map(async (p) => [p, await readFile(at(p), "utf8")]));
  t.after(async () => { for (const [p, text] of originals) await writeFile(at(p), text); });
  for (const flag of ["exit-now", "close-side", "reload"]) await rm(at(`src-tauri/${flag}`), { force: true });
  await copyFile(at(`tauri.${windows}.json`), at("src-tauri/tauri.conf.json"));
  for (const extra of [".craidd", "src-tauri/.craidd"]) await rm(at(extra), { recursive: true, force: true });
  await writeFile(at("src-tauri/src-tauri.craidd"), `[project]\nname = "src-tauri"\nlanguage = "rust"\nroot = "."\nkind = "application"\n`);
  await writeFile(at("lab.cln"), `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["src-tauri/src-tauri.craidd"]\n\n[[config]]\nname = "App"\nkind = "${kind}"\ntarget = "src-tauri/src-tauri.craidd"\nmethod = "${method}"\ncommand = "${command}"\n${extra}`);
  const ide = await start(t, `v-tauri-${name}`, APP, environment);
  await openSolution(ide.app, at("lab.cln"), "lab");
  return ide;
}

const parts = (file) => file.split("/");
/** Put the breakpoint on (or, a second time, off) a line. */
async function toggle(ide, file, line) { await ide.front(); await ide.ed.open(...parts(file)); await ide.ed.goTo(String(line)); await ide.app.wd.keys(F9); await sleep(300); }
const snap = async (ide) => { const s = await ide.session(); return `${s.status} ${s.where ?? ""} ${s.reason ?? ""}`.trim(); };
async function threads(ide) {
  await click(ide, "//button[@aria-haspopup='dialog' and contains(@aria-label,'hreads')]"); await sleep(300);
  const list = await ide.app.wd.execute(`return [...document.querySelectorAll("button[aria-label*=', ID ']")].map((b) => b.getAttribute("aria-label"));`);
  await ide.app.wd.execute("document.querySelector('.fixed.inset-0.z-40')?.click();");
  return list;
}
async function choose(ide, pattern) {
  await click(ide, "//button[@aria-haspopup='dialog' and contains(@aria-label,'hreads')]"); await sleep(300);
  const found = await ide.app.wd.execute(`const b = [...document.querySelectorAll("button[aria-label*=', ID ']")].find((b) => new RegExp(arguments[0]).test(b.getAttribute("aria-label"))); b?.click(); return b?.getAttribute("aria-label") ?? null;`, [pattern]);
  await sleep(500);
  await ide.app.wd.execute("document.querySelector('.fixed.inset-0.z-40')?.click();");
  return found;
}
const windowThreads = async (ide) => (await threads(ide)).filter((label) => /^Tauri window/.test(label));
const program = (ide, ms = 90_000) => ide.app.waitFor("app with its ports", async () => { const [p] = await ide.programs(); return { done: p?.ports.length === 2, value: p }; }, ms, 200);
const running = async (ide) => { const p = await program(ide); await status(ide, /running/, 30_000); await ide.said(/only this computer can reach/, 60_000); await sleep(1500); return p; };
const portOf = (address) => Number(address.split(":").pop());
const listeningOn = (ports) => listeners().filter((l) => ports.includes(portOf(l.address)));
/** After an end: no app, no inspector ports, no Vite, no adapter or lldb-dap of this test's. */
async function clean(ide, ports, how) {
  const started = Date.now();
  const left = await ide.app.waitFor(`all gone after ${how}`, async () => {
    const value = { app: (await ide.programs()).length, ports: listeningOn(ports.map(portOf)), vite: listeningOn([VITE]).length, adapters: (await ownProcesses(ide.app, /CRAIDD_NODE_DEBUG_ADAPTER|lldb-dap|lldb-server/)).length };
    return { done: !value.app && !value.ports.length && !value.vite && !value.adapters, value };
  }, 15_000, 200).then(() => "nothing left", (error) => error.message.slice(0, 400));
  note(`after ${how}`, `${left} (${Date.now() - started} ms), session: ${await snap(ide)}`);
}
const stop = async (ide, ports, how) => { await ide.key([SHIFT, F5]); await ide.ended().catch((e) => note(`${how}: session did not end`, e.message.slice(0, 300))); await clean(ide, ports, how); };

test("flow: load code, a second file, condition, values, steps, and a step that calls Rust", only("flow"), async (t) => {
  const ide = await setup(t, { name: "flow" });
  await ide.breakpoint(MAIN, 5);
  await ide.key(F5);
  await ide.at("main.tsx:5", 180_000);
  note("load stop", { at: await snap(ide), stack: flat(await ide.section("Call stack")) });
  await ide.breakpoint(TALLY, 4);
  await condition(ide, 4, "factor > 2 && value === 2");
  await toggle(ide, MAIN, 5);
  await ide.key(F5);
  await ide.at("tally.ts:4", 30_000);
  note("condition stop", { stack: flat(await ide.section("Call stack")), variables: flat(await ide.section("Variables")) });
  note("watch", await watch(ide, "total + ':' + value + ':' + factor + ':' + values.length", /\d+:2:\d+:3/));
  await ide.ed.open(...parts(TALLY)); await ide.ed.goTo("4:6"); note("hover", flat(await ide.ed.hover())); await ide.app.wd.keys(ESCAPE);
  await shot(ide, "tauri-tally-paused");
  note("threads while window paused", await threads(ide));
  await toggle(ide, TALLY, 4);
  await ide.key([SHIFT, F11]); await sleep(1500); note("step out", await snap(ide));
  await ide.key(F10); await sleep(1500); note("step over", await snap(ide));
  if (!/main\.tsx:11/.test(await snap(ide))) { await ide.key(F10); await sleep(1500); note("step over again", await snap(ide)); }
  await toggle(ide, LIB, 8);
  await ide.ed.open(...parts(MAIN));
  await ide.key(F10);
  await ide.at("lib.rs:8", 20_000);
  note("window step called Rust", { at: await snap(ide), stack: flat(await ide.section("Call stack")).slice(0, 200), variables: flat(await ide.section("Variables")) });
  await shot(ide, "tauri-rust-inside-window-step");
  await ide.key(F10); await sleep(1500); note("Rust step over", await snap(ide));
  await toggle(ide, LIB, 8);
  await ide.key(F5); await sleep(2000);
  note("Rust continued, window step finishes", { at: await snap(ide), variables: flat(await ide.section("Variables")) });
  await ide.key(F5); await sleep(2000); note("continue", await snap(ide));
  await pause(ide); await sleep(2500); note("Pause button with both running", await snap(ide));
  await ide.key(F5); await sleep(1500); note("continue after pause", await snap(ide));
  const p = await program(ide);
  await stop(ide, p.ports, "Stop while running");
});

test("both: Rust stops while the window is paused, continued in either order", only("both"), async (t) => {
  const ide = await setup(t, { name: "both" });
  await ide.breakpoint(TALLY, 4);
  await ide.key(F5);
  await ide.at("tally.ts:4", 180_000);
  await toggle(ide, TALLY, 4);
  note("window paused", await snap(ide));
  await toggle(ide, LIB, 13);
  await sleep(1500);
  note("Rust breakpoint while window paused", { at: await snap(ide), threads: await threads(ide) });
  note("choose window thread", await choose(ide, "^Tauri window"));
  note("window stack while Rust paused", { at: await snap(ide), stack: flat(await ide.section("Call stack")), variables: flat(await ide.section("Variables")), watch: flat(await ide.section("Watch")) });
  await shot(ide, "tauri-window-while-rust-paused");
  // Order 1: Rust goes on first.
  await choose(ide, "paused.*|^(?!Tauri).*paused");
  note("rust chosen", await snap(ide));
  await toggle(ide, LIB, 13);
  await ide.key(F5); await sleep(2000);
  note("order 1: after Rust continue", { at: await snap(ide), variables: flat(await ide.section("Variables")) });
  await ide.key(F5); await sleep(2000); note("order 1: after second continue", await snap(ide));
  // Order 2: the window goes on first, while Rust stays paused.
  await toggle(ide, TALLY, 4); await ide.at("tally.ts:4", 20_000); await toggle(ide, TALLY, 4);
  await toggle(ide, LIB, 13); await sleep(1500); note("order 2: both paused", await snap(ide));
  await toggle(ide, LIB, 13);
  note("order 2: choose window", await choose(ide, "^Tauri window"));
  await ide.key(F5); await sleep(2000); note("order 2: continued the window", { at: await snap(ide), threads: await threads(ide) });
  await ide.key(F5); await sleep(2500); note("order 2: then continue again", { at: await snap(ide), threads: await windowThreads(ide) });
  // Step the window while Rust is paused.
  await toggle(ide, TALLY, 4); await ide.at("tally.ts:4", 20_000); await toggle(ide, TALLY, 4);
  await toggle(ide, LIB, 13); await sleep(1500); await toggle(ide, LIB, 13);
  await choose(ide, "^Tauri window");
  await ide.key(F10); await sleep(1500); note("step window while Rust paused", await snap(ide));
  await ide.key(F5); await sleep(2000); note("then continue Rust", await snap(ide));
  // A breakpoint set in the window's file while Rust is paused, and one removed.
  await ide.key(F5); await sleep(1500);
  await toggle(ide, LIB, 13); await ide.at("lib.rs:13", 20_000); await toggle(ide, LIB, 13);
  await toggle(ide, MAIN, 9);
  note("window breakpoint added while Rust paused", await snap(ide));
  await ide.key(F5); await sleep(2500); note("after Rust continue", await snap(ide));
  await toggle(ide, MAIN, 9); await ide.key(F5); await sleep(2500); note("removed, continue", await snap(ide));
  const p = await program(ide);
  await stop(ide, p.ports, "Stop at the end of both");
});

test("stops: Stop at awkward moments, then Debug works again", only("stops"), async (t) => {
  const ide = await setup(t, { name: "stops" });
  await ide.breakpoint(TALLY, 4);
  const begin = async () => { await ide.key(F5); await ide.at("tally.ts:4", 180_000); return program(ide); };
  let p = await begin();
  await ide.key(F10); await ide.app.wd.keys([SHIFT, F5]); await ide.ended().catch(() => {}); await clean(ide, p.ports, "Stop at once after a step");
  p = await begin(); await toggle(ide, LIB, 8); await toggle(ide, TALLY, 4);
  await ide.key([SHIFT, F11]); await sleep(1200); await ide.key(F10); await sleep(1200); note("before stop", await snap(ide));
  await ide.key(F10); await sleep(1500); note("stepped into Rust", await snap(ide));
  await stop(ide, p.ports, "Stop with Rust paused inside a window step");
  await toggle(ide, LIB, 8); await toggle(ide, TALLY, 4);
  p = await begin(); await toggle(ide, LIB, 13); await sleep(1500); note("both paused", await snap(ide));
  await stop(ide, p.ports, "Stop with both paused");
  await toggle(ide, LIB, 13); await toggle(ide, TALLY, 4);
  for (const wait of [0, 400, 1500, 2500, 3500, 5000]) {
    await ide.key(F5); await sleep(wait); const then = await snap(ide);
    const before = (await ide.programs())[0]?.ports ?? [];
    await ide.key([SHIFT, F5]); await sleep(6000);
    note(`Stop ${wait} ms after F5 (was ${then.slice(0, 60)})`, { now: await snap(ide), app: (await ide.programs()).length, ports: listeningOn(before.map(portOf)).length, vite: listeningOn([VITE]).length, adapters: (await ownProcesses(ide.app, /CRAIDD_NODE_DEBUG_ADAPTER|lldb-dap/)).length });
  }
  await ide.key(F5); p = await running(ide); note("Debug again after those", await snap(ide));
  await stop(ide, p.ports, "final Stop");
});

test("edit: the file is changed while the window is paused, outside and inside Craidd", only("edit"), async (t) => {
  const ide = await setup(t, { name: "edit" });
  const marks = () => ide.app.wd.execute("return [...document.querySelectorAll('.breakpoints, body')].length && document.body.innerText.match(/tally\\.ts:\\d+/g);");
  const press = (label) => ide.app.wd.execute(`const b = [...document.querySelectorAll("button")].find((e) => e.textContent.trim() === arguments[0]); b?.click(); return !!b;`, [label]);
  const go = async (what) => { await ide.key(F5); await sleep(3500); note(what, { at: await snap(ide), listed: await marks(), windows: await windowThreads(ide), variables: flat(await ide.section("Variables")) }); };
  await ide.breakpoint(TALLY, 6);
  await ide.key(F5); await ide.at("tally.ts:6", 180_000);
  const text = await readFile(at(TALLY), "utf8");
  await writeFile(at(TALLY), `// added one\n// added two\n${text}`);
  await sleep(2500);
  note("A outside edit, breakpoint left in place, still paused", { at: await snap(ide), listed: await marks(), editor: flat(await ide.ed.text()).slice(0, 120) });
  await go("A continue");
  note("A editor after", flat(await ide.ed.text()).slice(0, 160));
  await shot(ide, "tauri-edit-outside");
  await go("A continue again");
  note("A dialog or output", { dialog: flat(await ide.app.wd.execute("return document.querySelector('[role=dialog]')?.innerText ?? '';")), output: await tail(ide, 300) });
  const p = await program(ide);
  await stop(ide, p.ports, "Stop A");
  await writeFile(at(TALLY), text);
  // B: typed in Craidd and saved while paused, with a breakpoint left in place.
  const next = await setup(t, { name: "edit-inside" });
  Object.assign(ide, next);
  await ide.breakpoint(TALLY, 6);
  await ide.key(F5); await ide.at("tally.ts:6", 180_000);
  await ide.ed.open(...parts(TALLY)); await ide.ed.goTo("1"); await ide.ed.type("// typed one\n// typed two\n"); await sleep(300);
  await ide.app.wd.keys([CONTROL, "s"]); await sleep(2500);
  note("B typed and saved while paused", { at: await snap(ide), listed: await marks(), editor: flat(await ide.ed.text()).slice(0, 120), disk: (await readFile(at(TALLY), "utf8")).split("\n").slice(0, 3) });
  await shot(ide, "tauri-edit-inside-paused");
  await go("B continue");
  await shot(ide, "tauri-edit-inside-after");
  await go("B continue again");
  // C: a syntax error while running, then the fix.
  await ide.breakpoint(TALLY, 8).catch((e) => note("C remove", e.message.slice(0, 200)));
  const now = await readFile(at(TALLY), "utf8");
  await writeFile(at(TALLY), now.replace("return total;", "return total +;")); await sleep(3000);
  note("C syntax error", { at: await snap(ide), windows: await windowThreads(ide), output: await tail(ide, 300) });
  await writeFile(at(TALLY), now); await sleep(5000);
  note("C fixed", { at: await snap(ide), windows: await windowThreads(ide), output: await tail(ide, 300) });
  await go("C continue");
  const q = await program(ide);
  await stop(ide, q.ports, "Stop B");
});

test("ports: address, browser, forged origin, another program, and every kind of end", only("ports"), async (t) => {
  const ide = await setup(t, { name: "ports" });
  await ide.ed.open(...parts(MAIN));
  note("listening before Debug", await ownListeners(ide));
  await ide.key(F5); let p = await running(ide);
  const ports = p.ports.map(portOf);
  note("ports while debugging", { app: p.ports, everything: (await ownListeners(ide)).map((l) => l.address) });
  const outside = Object.values(networkInterfaces()).flat().filter((i) => !i.internal && i.family === "IPv4").map((i) => i.address);
  for (const port of ports) for (const a of outside) assert.equal(await connects(a, port), false);
  note("other machine addresses refused", `${outside.length} addresses tried`);
  let inspector, pages;
  for (const port of ports) {
    const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }).then((r) => r.text(), (e) => String(e));
    const found = page.match(/\/socket\/\d+\/\d+\/WebPage/g);
    note(`port ${port} page list without an origin`, found ?? flat(page).slice(0, 120));
    if (found) { inspector = port; pages = [...new Set(found)]; }
  }
  note("browser page", await browserTries(inspector, pages));
  for (const port of ports) note(`browser page, other port ${port}`, await browserTries(port, ["/", ...pages]));
  for (const [what, headers] of [["foreign origin", { Origin: "http://evil.example" }], ["the app's Vite origin", { Origin: `http://127.0.0.1:${VITE}` }], ["origin null", { Origin: "null" }], ["disguised host", { Host: `evil.example:${inspector}` }], ["localhost origin", { Origin: `http://localhost:${inspector}` }], ["its own origin", { Origin: `http://127.0.0.1:${inspector}` }]]) {
    note(`handshake, ${what}`, await handshake(inspector, pages[0], headers)); await sleep(300);
  }
  note("Craidd after those", { at: await snap(ide), threads: await windowThreads(ide), output: flat((await ide.output()).slice(-300)) });
  // Positive control, and what Craidd says when another local program takes the window.
  const thief = new WebSocket(`ws://127.0.0.1:${inspector}${pages[0]}`);
  note("a local program without an origin", await new Promise((r) => { thief.onopen = () => r("ACCEPTED"); thief.onerror = () => r("refused"); }));
  await sleep(3000);
  note("Craidd says", flat((await ide.output()).slice(-500)));
  note("threads after", await windowThreads(ide));
  await shot(ide, "tauri-another-program");
  thief.close();
  await stop(ide, p.ports, "Stop after another program");
  const begin = async () => { await ide.key(F5); return running(ide); };
  p = await begin(); await writeFile(at("src-tauri/exit-now"), ""); await ide.ended(); await clean(ide, p.ports, "the app exits itself (code 7)");
  note("exit output", flat((await ide.output()).slice(-200)));
  p = await begin(); process.kill(p.pid, "SIGKILL"); await ide.ended(); await clean(ide, p.ports, "app killed");
  p = await begin(); for (const pid of await ownProcesses(ide.app, /CRAIDD_NODE_DEBUG_ADAPTER/)) process.kill(pid, "SIGKILL"); await ide.ended(); await clean(ide, p.ports, "Craidd's adapter killed");
  p = await begin(); for (const pid of await ownProcesses(ide.app, /^\S*lldb-dap\b/)) process.kill(pid, "SIGKILL"); await ide.ended(); await clean(ide, p.ports, "lldb-dap killed");
  const first = await ide.app.wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label;");
  p = await begin();
  const other = await openSolution(ide.app, at("lab.cln"), "lab");
  await ide.app.invoke("close_linked_window", { targetLabel: first });
  await switchToLabel(ide.app, other);
  await clean(ide, p.ports, "IDE window closed");
  await ide.ed.open(...parts(MAIN));
  p = await begin();
  const tree = await ownProcesses(ide.app, /\/debug\/app( |$)|CRAIDD_NODE_DEBUG_ADAPTER|lldb-dap|vite/);
  const host = await ide.app.hostIdentity();
  ide.app.crashed = true;
  process.kill(host.pid, "SIGKILL"); // The Craidd this test started.
  await sleep(3000);
  note("after Craidd killed", { listening: listeningOn([...p.ports.map(portOf), VITE]), alive: tree.filter((pid) => existsSync(`/proc/${pid}`)) });
});

test("windows: an app with two windows, one closed or reloaded while paused", only("windows"), async (t) => {
  const ide = await setup(t, { windows: "two", name: "windows" });
  await ide.ed.open(...parts(MAIN));
  await ide.key(F5); let p = await running(ide);
  await ide.app.waitFor("two window threads", async () => { const v = await windowThreads(ide); return { done: v.length === 2, value: v }; }, 20_000, 1000);
  note("threads", await threads(ide));
  await toggle(ide, TALLY, 4); await sleep(2500);
  note("breakpoint hit in two windows", { at: await snap(ide), threads: await windowThreads(ide) });
  await shot(ide, "tauri-two-app-windows");
  await toggle(ide, TALLY, 4);
  await ide.key(F10); await sleep(1500); note("step one", await snap(ide));
  await ide.key(F5); await sleep(2000); note("continue one: the other is shown", { at: await snap(ide), threads: await windowThreads(ide) });
  await ide.key(F5); await sleep(2000); note("continue other", { at: await snap(ide), threads: await windowThreads(ide) });
  // Close the side window while it is the paused one that is shown.
  await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
  note("choose side", await choose(ide, "^Tauri window 2"));
  note("before close", { at: await snap(ide), threads: await windowThreads(ide) });
  await writeFile(at("src-tauri/close-side"), ""); await sleep(3000);
  note("side closed while paused", { at: await snap(ide), threads: await windowThreads(ide), output: flat((await ide.output()).slice(-300)) });
  await ide.key(F5); await sleep(2000); note("continue after close", { at: await snap(ide), threads: await windowThreads(ide) });
  // Rust reloads the window while it is paused.
  await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
  note("paused before reload", await snap(ide));
  await writeFile(at("src-tauri/reload"), ""); await sleep(4000);
  note("reloaded by Rust while paused", { at: await snap(ide), threads: await windowThreads(ide), stack: flat(await ide.section("Call stack")) });
  await ide.key(F5); await sleep(2500);
  note("continue after reload", { at: await snap(ide), threads: await windowThreads(ide), output: flat((await ide.output()).slice(-300)) });
  await toggle(ide, TALLY, 4); await sleep(3000); note("breakpoint after reload", await snap(ide));
  await stop(ide, p.ports, "Stop, two-window app");
});

test("linked: two Craidd windows on the same app", only("linked"), async (t) => {
  const ide = await setup(t, { name: "linked" });
  await ide.ed.open(...parts(MAIN));
  const first = await ide.app.wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label;");
  const second = await openSolution(ide.app, at("lab.cln"), "lab");
  await ide.ed.open(...parts(MAIN));
  for (const label of [first, second]) { await switchToLabel(ide.app, label); await ide.key(F5); await status(ide, /running/, 180_000); await ide.said(/only this computer can reach/, 90_000); }
  await sleep(2000);
  const apps = await ide.programs();
  note("two apps", apps);
  await toggle(ide, TALLY, 4); await ide.at("tally.ts:4", 30_000);
  note("window 2 paused", await snap(ide));
  await switchToLabel(ide.app, first); note("window 1 meanwhile", await snap(ide));
  await ide.key([SHIFT, F5]); await ide.ended();
  await ide.app.waitFor("one app", async () => ({ done: (await ide.programs()).length === 1 }), 10_000, 200);
  note("after Stop in window 1", { apps: await ide.programs(), vite: listeningOn([VITE]).length });
  await switchToLabel(ide.app, second);
  await ide.key(F10); await sleep(1500); note("window 2 steps", await snap(ide));
  await toggle(ide, TALLY, 4); await ide.key(F5); await sleep(2000); note("window 2 continues", await snap(ide));
  await switchToLabel(ide.app, first); note("window 1 stays over", await snap(ide));
  await switchToLabel(ide.app, second);
  const [left] = await ide.programs();
  await stop(ide, left.ports, "Stop in window 2");
});

test("off: Run, the release profile, the switch and an old Node open nothing", only("off"), async (t) => {
  for (const [what, options] of [["Run", { kind: "run", method: "npm", command: "npm run tauri dev", name: "run" }], ["switch off", { name: "switch", environment: { CRAIDD_DEBUG_WINDOW: "0" } }], ["old Node", { name: "oldnode" }]]) {
    await t.test(what, async (t) => {
      const ide = await setup(t, options);
      if (what === "old Node") {
        const folder = await mkdtemp(join(tmpdir(), "old-"));
        await writeFile(join(folder, "node"), "#!/bin/sh\necho v20.11.0\n"); await chmod(join(folder, "node"), 0o755);
        await ide.app.invoke("set_tool_default", { language: "typescript", role: "runtime", path: join(folder, "node") });
      }
      if (what === "Run") {
        await ide.ed.open(...parts(MAIN));
        await click(ide, "//button[starts-with(@title,'Run') or starts-with(@aria-label,'Run')]");
      } else {
        await ide.breakpoint(TALLY, 4); await toggle(ide, LIB, 8); await ide.key(F5); await ide.at("lib.rs:8", 180_000);
        note(`${what}: stop`, { at: await snap(ide), threads: await windowThreads(ide), problems: flat(await ide.app.wd.execute("return [...document.querySelectorAll('[title]')].map((e) => e.title).filter((x) => /breakpoint|unverified/i.test(x)).join(' / ');")) });
        note(`${what}: output`, flat((await ide.output()).split("\n").filter((l) => /Rust only|reach|TypeScript|breakpoint/i.test(l)).join("\n")));
        await shot(ide, `tauri-${options.name}`);
      }
      const app = await ide.app.waitFor("app", async () => { const [p] = await ide.programs(); return { done: Boolean(p), value: p }; }, 150_000, 300);
      await sleep(4000);
      note(`${what}: listening`, { app: (await ide.programs()).flatMap((x) => x.ports), others: (await ownListeners(ide)).map((l) => l.address) });
      assert.deepEqual((await ide.programs()).flatMap((x) => x.ports), []);
    });
  }
});

test("stepcall: a window step over a line that calls Rust, and a Rust step there, with a timeline", only("stepcall"), async (t) => {
  const ide = await setup(t, { name: "stepcall" });
  const timeline = async (what, ms = 3000) => { const seen = []; const start = Date.now(); while (Date.now() - start < ms) { const s = await snap(ide); if (seen.at(-1)?.[1] !== s) seen.push([Date.now() - start, s]); await sleep(100); } note(what, seen.map(([a, b]) => `${a}ms ${b}`).join(" > ")); };
  await ide.breakpoint(MAIN, 11);
  await ide.key(F5); await ide.at("main.tsx:11", 180_000);
  await toggle(ide, MAIN, 11);
  await toggle(ide, LIB, 8);
  note("paused in the window before the step", await snap(ide));
  await ide.key(F10); await timeline("F10 on main.tsx:11, which calls Rust");
  note("stack", flat(await ide.section("Call stack")).slice(0, 120));
  await ide.key(F10); await timeline("F10 in Rust on lib.rs:8");
  await ide.key(F10); await timeline("F10 in Rust again");
  await toggle(ide, LIB, 8);
  await ide.key(F5); await timeline("continue Rust", 4000);
  note("window after", { variables: flat(await ide.section("Variables")), stack: flat(await ide.section("Call stack")) });
  // The same Rust stop with the window merely running, for comparison.
  await ide.key(F5); await sleep(1500);
  await toggle(ide, LIB, 8); await ide.at("lib.rs:8", 20_000); await toggle(ide, LIB, 8);
  await ide.key(F10); await timeline("Rust only: F10 on lib.rs:8");
  await ide.key(F5); await timeline("Rust only: continue");
  const p = await program(ide);
  await stop(ide, p.ports, "Stop");
});

const tail = async (ide, n = 400) => flat((await ide.output()).slice(-n));
const selected = (ide) => ide.app.wd.execute(`return document.querySelector("button[aria-haspopup='dialog'][aria-label*='hreads']")?.textContent.trim();`);

test("why: what is shown for the window's values while Rust is paused", only("why"), async (t) => {
  const ide = await setup(t, { name: "why" });
  await ide.breakpoint(TALLY, 4);
  await ide.key(F5); await ide.at("tally.ts:4", 180_000);
  await toggle(ide, TALLY, 4);
  note("variables while only the window is paused", flat(await ide.section("Variables")));
  await toggle(ide, LIB, 13); await sleep(1500); await toggle(ide, LIB, 13);
  note("choose", await choose(ide, "^Tauri window"));
  await ide.ed.open(...parts(TALLY));
  await ide.app.wd.sendKeys(await ide.app.wd.find("//input[@placeholder='Add expression']"), "total" + ENTER); await sleep(1500);
  note("watch total", flat(await ide.section("Watch")));
  await ide.ed.goTo("4:6"); note("hover", await ide.ed.hover().then(flat, () => "no hover"));
  await ide.app.wd.keys(ESCAPE);
  note("call stack", flat(await ide.section("Call stack")));
  note("panel", flat(await ide.app.wd.execute("return [...document.querySelectorAll('div')].find((e) => e.textContent.trim() === 'Session')?.parentElement.parentElement.innerText ?? '';")));
  note("output mentions Rust is paused", /Rust is paused/.test(await ide.output()));
  note("any element says it", await ide.app.wd.execute("return /Rust is paused, and the window/.test(document.body.innerHTML);"));
  await shot(ide, "tauri-window-values-while-rust-paused");
  const p = await program(ide);
  await stop(ide, p.ports, "Stop");
});

for (const how of ["as Craidd leaves it", "after choosing the Rust thread"]) {
  test(`stuck: Step over in Rust reached by a window step, ${how}`, only("stuck"), async (t) => {
    const ide = await setup(t, { name: `stuck-${how.split(" ")[0]}` });
    await ide.breakpoint(MAIN, 11);
    await ide.key(F5); await ide.at("main.tsx:11", 180_000);
    await toggle(ide, MAIN, 11);
    await toggle(ide, LIB, 8);
    await ide.key(F10); await ide.at("lib.rs:8", 10_000);
    await toggle(ide, LIB, 8);
    note("stopped", { at: await snap(ide), thread: await selected(ide) });
    if (how !== "as Craidd leaves it") { note("chose", await choose(ide, "^app, ID .*paused")); note("then", { at: await snap(ide), thread: await selected(ide) }); }
    await shot(ide, `tauri-step-into-rust-${how.split(" ")[0]}`);
    for (const n of [1, 2]) {
      const before = (await ide.output()).length;
      await ide.key(F10); await sleep(3000);
      note(`F10 number ${n}`, { at: await snap(ide), thread: await selected(ide), newOutput: flat((await ide.output()).slice(before)), alert: await ide.app.wd.execute("return document.querySelector('[role=alert]')?.innerText ?? '';") });
    }
    await ide.key(F11); await sleep(3000); note("F11", await snap(ide));
    await ide.key(F5); await sleep(3000); note("F5", { at: await snap(ide), thread: await selected(ide), variables: flat(await ide.section("Variables")) });
    await ide.key(F5); await sleep(2000); note("F5 again", await snap(ide));
    const p = await program(ide);
    await stop(ide, p.ports, "Stop");
  });
}

test("order1: both paused, Rust continues first", only("order1"), async (t) => {
  const ide = await setup(t, { name: "order1" });
  await ide.breakpoint(TALLY, 4);
  await ide.key(F5); await ide.at("tally.ts:4", 180_000);
  await toggle(ide, TALLY, 4);
  await toggle(ide, LIB, 13); await sleep(1500); await toggle(ide, LIB, 13);
  note("both paused", { at: await snap(ide), windows: await windowThreads(ide) });
  await ide.key(F5); await sleep(2500);
  note("Continue with Rust selected", { at: await snap(ide), thread: await selected(ide), variables: flat(await ide.section("Variables")) });
  await ide.key(F10); await sleep(2000); note("then step the window", { at: await snap(ide), variables: flat(await ide.section("Variables")) });
  await ide.key(F5); await sleep(2500); note("continue", { at: await snap(ide), windows: await windowThreads(ide) });
  const p = await program(ide);
  await stop(ide, p.ports, "Stop");
});

const describe = async (pid) => { try { const stat = await readFile(`/proc/${pid}/stat`, "utf8"); const [state, ppid] = stat.split(")").at(-1).trim().split(/\s+/); const cmd = (await readFile(`/proc/${pid}/cmdline`, "utf8")).replaceAll("\0", " ").slice(-70); const parent = (await readFile(`/proc/${ppid}/cmdline`, "utf8")).replaceAll("\0", " ").slice(0, 60); const tracer = /TracerPid:\s+(\d+)/.exec(await readFile(`/proc/${pid}/status`, "utf8"))?.[1]; return { pid, state, ppid: Number(ppid), parent, tracer, cmd }; } catch { return { pid, gone: true }; } };

test("lldbdies: lldb-dap is killed under the app", only("lldbdies"), async (t) => {
  const ide = await setup(t, { name: "lldbdies" });
  await ide.ed.open(...parts(MAIN));
  for (const round of ["running", "paused in the window"]) {
    if (round !== "running") await ide.breakpoint(TALLY, 4);
    await ide.key(F5);
    const p = round === "running" ? await running(ide) : (await ide.at("tally.ts:4", 180_000), await program(ide));
    note(`${round}: app`, await describe(p.pid));
    const dap = await ownProcesses(ide.app, /^\S*lldb-dap\b/), server = await ownProcesses(ide.app, /lldb-server/);
    note(`${round}: debugger processes`, { dap, server });
    for (const pid of dap) process.kill(pid, "SIGKILL"); // Belongs to this test's own debug session.
    await sleep(8000);
    note(`${round}: 8 s after`, { session: await snap(ide), app: await describe(p.pid), listening: listeningOn(p.ports.map(portOf)), output: await tail(ide, 300) });
    await shot(ide, `tauri-lldb-dap-killed-${round.split(" ")[0]}`);
    if (listeningOn(p.ports.map(portOf)).length) {
      const page = await fetch(`http://127.0.0.1:${portOf(p.ports[0])}/`, { signal: AbortSignal.timeout(2000) }).then((r) => r.text(), () => fetch(`http://127.0.0.1:${portOf(p.ports[1])}/`, { signal: AbortSignal.timeout(2000) }).then((r) => r.text(), (e) => String(e)));
      note(`${round}: the orphan's port answers`, page.match(/\/socket\/\d+\/\d+\/WebPage/g) ?? page.slice(0, 80));
      process.kill(p.pid, "SIGKILL"); // The app this test started, left behind.
      await sleep(1000);
    }
  }
});

test("lldbdies-off: the same with the window switched off, which starts lldb-dap as before this work", only("lldboff"), async (t) => {
  const ide = await setup(t, { name: "lldboff", environment: { CRAIDD_DEBUG_WINDOW: "0" } });
  await ide.ed.open(...parts(MAIN));
  await ide.key(F5);
  const p = await ide.app.waitFor("app", async () => { const [x] = await ide.programs(); return { done: Boolean(x), value: x }; }, 180_000, 300);
  await status(ide, /running/, 60_000); await sleep(3000);
  note("app before", await describe(p.pid));
  for (const pid of await ownProcesses(ide.app, /^\S*lldb-dap\b/)) process.kill(pid, "SIGKILL");
  await sleep(8000);
  note("8 s after", { session: await snap(ide), app: await describe(p.pid), listening: listeners().filter((l) => l.pid === p.pid) });
  try { process.kill(p.pid, "SIGKILL"); } catch {} // The app this test started.
});

test("reload: the app navigates its window while it is paused", only("reload"), async (t) => {
  const ide = await setup(t, { name: "reload" });
  await ide.ed.open(...parts(MAIN));
  await ide.breakpoint(TALLY, 4);
  await ide.key(F5); await ide.at("tally.ts:4", 180_000);
  await toggle(ide, TALLY, 4);
  note("paused", { at: await snap(ide), windows: await windowThreads(ide) });
  await writeFile(at("src-tauri/reload"), ""); await sleep(5000);
  note("5 s after the reload", { at: await snap(ide), windows: await windowThreads(ide), variables: flat(await ide.section("Variables")) });
  await shot(ide, "tauri-reloaded-while-paused");
  for (const [what, keys] of [["Continue", [F5]], ["Step over", [F10]], ["Continue again", [F5]]]) {
    const before = (await ide.output()).length;
    await ide.key(...keys); await sleep(2500);
    note(what, { at: await snap(ide), windows: await windowThreads(ide), said: flat((await ide.output()).slice(before)) });
  }
  await ide.breakpoint(TALLY, 6); await sleep(3000);
  note("a new breakpoint in the reloaded code", { at: await snap(ide), windows: await windowThreads(ide), variables: flat(await ide.section("Variables")) });
  const before = (await ide.output()).length;
  await ide.key(F5); await sleep(2500);
  note("Continue after that", { at: await snap(ide), windows: await windowThreads(ide), said: flat((await ide.output()).slice(before)) });
  await shot(ide, "tauri-reloaded-after");
  const p = await program(ide);
  await stop(ide, p.ports, "Stop");
});

test("closeshown: the app closes the window that is paused and shown", only("closeshown"), async (t) => {
  for (const which of [1, 2]) {
    await t.test(`shown thread ${which}`, async (t) => {
      const ide = await setup(t, { windows: "two", name: `closeshown-${which}` });
      await ide.ed.open(...parts(MAIN));
      await ide.key(F5); await running(ide);
      await ide.app.waitFor("two", async () => { const v = await windowThreads(ide); return { done: v.length === 2, value: v }; }, 20_000, 1000);
      await toggle(ide, TALLY, 4); await sleep(2500); await toggle(ide, TALLY, 4);
      note("chose", await choose(ide, which === 1 ? "^Tauri window: main," : "^Tauri window: side,"));
      await writeFile(at("src-tauri/close-side"), ""); await sleep(3000);
      const after = await windowThreads(ide);
      note("after close", { at: await snap(ide), windows: after });
      const before = (await ide.output()).length;
      await ide.key(F5); await sleep(2500);
      note("Continue", { at: await snap(ide), windows: await windowThreads(ide), said: flat((await ide.output()).slice(before)) });
      await ide.key(F5); await sleep(2500);
      note("Continue again", { at: await snap(ide), windows: await windowThreads(ide) });
      const p = (await ide.programs())[0];
      await stop(ide, p.ports, "Stop");
    });
  }
});

for (const [what, options] of [
  ["release profile", { name: "rel-profile", pick: true, extra: `profiles = ["debug", "release"]\n` }],
  ["release in the command", { name: "rel-command", command: "cargo build --release" }],
]) {
  test(`release: Debug with the ${what}`, only("release"), async (t) => {
    const ide = await setup(t, options);
    await ide.ed.open(...parts(MAIN));
    if (options.pick) {
      await click(ide, "//button[contains(.,'Profile')]"); await sleep(400);
      note("picked", await ide.app.wd.execute(`const b = [...document.querySelectorAll("button, [role=option], [role=menuitem], li")].find((e) => e.textContent.trim() === "release"); b?.click(); return b?.outerHTML.slice(0, 80) ?? "no release entry";`));
      await sleep(600);
    }
    await ide.key(F5);
    const p = await ide.app.waitFor("app", async () => { const [x] = (await ownProcesses(ide.app, /\/(debug|release)\/app( |$)/)); return { done: Boolean(x), value: x }; }, 390_000, 500);
    await sleep(6000);
    note(`${what}: app`, (await readFile(`/proc/${p}/cmdline`, "utf8")).replaceAll("\0", " "));
    note(`${what}: inspector variable`, (await readFile(`/proc/${p}/environ`, "utf8")).split("\0").filter((v) => /^WEBKIT_INSPECTOR/.test(v)));
    note(`${what}: listening`, listeners().filter((l) => l.pid === p));
    note(`${what}: session`, { at: await snap(ide), toolbar: flat(await ide.app.wd.execute("return document.body.innerText.match(/Profile[\\s\\S]{0,12}/)?.[0] ?? '';")), output: flat((await ide.output()).split("\n").filter((l) => /TypeScript|reach|release/i.test(l)).join(" / ")) });
    await ide.key([SHIFT, F5]); await ide.ended();
  });
}
