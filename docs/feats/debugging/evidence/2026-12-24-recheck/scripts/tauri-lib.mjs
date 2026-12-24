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


const tail = async (ide, n = 400) => flat((await ide.output()).slice(-n));
const selected = (ide) => ide.app.wd.execute(`return document.querySelector("button[aria-haspopup='dialog'][aria-label*='hreads']")?.textContent.trim();`);
const describe = async (pid) => { try { const stat = await readFile(`/proc/${pid}/stat`, "utf8"); const [state, ppid] = stat.split(")").at(-1).trim().split(/\s+/); const cmd = (await readFile(`/proc/${pid}/cmdline`, "utf8")).replaceAll("\0", " ").slice(-70); const parent = (await readFile(`/proc/${ppid}/cmdline`, "utf8")).replaceAll("\0", " ").slice(0, 60); const tracer = /TracerPid:\s+(\d+)/.exec(await readFile(`/proc/${pid}/status`, "utf8"))?.[1]; return { pid, state, ppid: Number(ppid), parent, tracer, cmd }; } catch { return { pid, gone: true }; } };
export { TW, APP, VITE, only, at, LIB, MAIN, TALLY, setup, parts, toggle, snap, threads, choose, windowThreads, program, running, portOf, listeningOn, clean, stop, tail, selected, describe };
