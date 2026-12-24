// Debugging Node programs in the real IDE. Opt-in: CRAIDD_TEST_NODE_DEBUG=1. Needs Node 22.18 or later.
// The adapter's own behaviour is tested without the IDE in tests/nodeDebugAdapter.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, cp, mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, openSolution, switchToLabel } from "./lib/harness.mjs";
import { editorOf, ownProcesses, sleep } from "./lib/editor.mjs";
import { WebDriver } from "./lib/webdriver.mjs";

const options = { timeout: 150_000, skip: process.env.CRAIDD_TEST_NODE_DEBUG ? false : "set CRAIDD_TEST_NODE_DEBUG=1" };
const { F5, F9, F10, F11, SHIFT, ENTER } = WebDriver.KEYS;
const PROGRAM = /node --inspect-wait/;

const SESSION = `
  const label = [...document.querySelectorAll("div")].find((el) => el.textContent.trim() === "Session");
  const lines = label ? [...label.parentElement.children].slice(1).map((el) => el.textContent.trim()) : [];
  return { status: lines[0] ?? null, where: lines[1] ?? null, reason: lines[2] ?? null };`;
const SECTION = `
  const label = [...document.querySelectorAll("div")].find((el) => el.textContent.trim() === arguments[0]);
  return label ? label.parentElement.innerText : "";`;
const OUTPUT = `
  const tab = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Output"); tab?.click();
  return tab ? tab.closest(".flex-col").innerText : "";`;

const FILES = {
  "add.ts": `export function add(left: number, right: number): number {\n  const sum: number = left + right;\n  return sum;\n}\n`,
  "main.ts": `import { add } from "./add.ts";\ninterface Item { name: string; price: number }\nconst items: Item[] = [{ name: "pen", price: 2 }, { name: "book", price: 9 }, { name: "bag", price: 30 }];\nlet total = 0;\nfor (const item of items) {\n  total = add(total, item.price);\n}\nconsole.log("total", total, process.argv.slice(2).join(","));\n`,
  "plain.js": `const greeting = "hello";\nconst size = greeting.length;\nconsole.log(greeting, size);\n`,
  "crash.ts": `function fail(why: string): never {\n  throw new Error(why);\n}\nsetTimeout(() => fail("broken on purpose"), 20);\n`,
  "server.ts": `let ticks: number = 0;\nsetInterval(() => {\n  ticks += 1;\n}, 50);\nconsole.log("serving", process.pid);\n`,
};

/** A disposable solution with one Debug configuration that runs `command`; null leaves it to package.json. */
async function project(t, command, extra = {}) {
  const root = await mkdtemp(join(tmpdir(), "cui node-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = command ? `\n[[config]]\nname = "Debug it"\nkind = "debug"\ntarget = "App.craidd"\nmethod = "node"\ncommand = "${command}"\n` : "";
  const files = { ...FILES, ...extra,
    "App.craidd": `[project]\nname = "App"\nlanguage = "typescript"\nroot = "."\nkind = "application"\n`,
    "lab.cln": `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["App.craidd"]\n${config}` };
  for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
  return { root, cln: join(root, "lab.cln") };
}

async function start(t, name, environment = {}) {
  const app = await launch(`debug-node-${name}`, { environment });
  t.after(() => app.close());
  const ed = editorOf(app);
  const ide = {
    app, ed,
    session: () => app.wd.execute(SESSION),
    section: (title) => app.wd.execute(SECTION, [title]),
    output: () => app.wd.execute(OUTPUT),
    async breakpoint(file, line) {
      await ed.open(...file.split("/"));
      await ed.goTo(line);
      await app.wd.keys(F9);
      await app.waitFor(`${file}:${line} listed`, async () => ({ done: (await app.wd.execute("return document.body.innerText;")).includes(`${file.split("/").at(-1)}:${line}`) }), 10_000, 50);
    },
    async key(...keys) { await ed.focus(); await app.wd.keys(...keys); },
    async at(where, ms = 20_000) {
      return app.waitFor(`paused at ${where}`, async () => { const value = await ide.session(); return { done: value.status === "paused" && value.where === where, value: { ...value, output: value.status === "paused" ? "" : (await ide.output()).slice(-600) } }; }, ms, 50);
    },
    async ended(ms = 15_000) {
      return app.waitFor("session over", async () => { const value = await ide.session(); return { done: !["paused", "running", "starting", "building"].includes(value.status), value }; }, ms, 50);
    },
    said: (pattern, ms = 10_000) => app.waitFor(`output ${pattern}`, async () => { const value = await ide.output(); return { done: pattern.test(value), value }; }, ms, 50),
    /** Programs this IDE is debugging, with the addresses each listens on. */
    async programs() {
      const listening = execFileSync("ss", ["-ltnpH"], { encoding: "utf8" }).split("\n");
      return (await ownProcesses(app, PROGRAM)).map((pid) => ({ pid, ports: listening.filter((line) => line.includes(`pid=${pid},`)).map((line) => line.trim().split(/\s+/)[3]) }));
    },
  };
  return ide;
}

const connects = (host, port) => new Promise((resolve) => {
  const socket = connect({ host, port, timeout: 1000 });
  for (const [name, answer] of [["connect", true], ["error", false], ["timeout", false]]) socket.once(name, () => { socket.destroy(); resolve(answer); });
});

test("a .ts program: breakpoint, values, Watch, hover, steps, output, and its end", options, async (t) => {
  const lab = await project(t, "node main.ts one two");
  const ide = await start(t, "ts");
  await openSolution(ide.app, lab.cln, "lab");
  await ide.breakpoint("main.ts", 6);
  await ide.key(F5);
  await ide.at("main.ts:6");
  assert.match(await ide.section("Call stack"), /main\.ts:6/);
  assert.match(await ide.section("Variables"), /item[\s\S]*pen/);
  const watch = await ide.app.wd.find("//input[@placeholder='Add expression']");
  await ide.app.wd.sendKeys(watch, "item.price * 10" + ENTER);
  await ide.app.waitFor("watch", async () => { const value = await ide.section("Watch"); return { done: /20/.test(value), value }; }, 5_000, 50);
  await ide.ed.goTo("6:4");
  assert.match(await ide.ed.hover(), /total[\s\S]*0/);
  await ide.app.screenshot("paused");
  await ide.app.wd.keys(WebDriver.KEYS.ESCAPE);
  await ide.key(F11);
  await ide.at("add.ts:2");
  assert.match(await ide.section("Call stack"), /add[\s\S]*add\.ts:2[\s\S]*main\.ts:6/);
  await ide.key(F10);
  await ide.at("add.ts:3");
  await ide.key([SHIFT, F11]);
  await ide.app.waitFor("back in main.ts", async () => { const value = await ide.session(); return { done: value.status === "paused" && /^main\.ts:[56]$/.test(value.where), value }; }, 10_000, 50);
  const [program] = await ide.programs();
  await ide.ed.open("main.ts"); await ide.ed.goTo("6"); await ide.key(F9);
  await ide.key(F5);
  await ide.ended();
  const output = await ide.said(/exited with code 0/);
  assert.match(output, /total 41 one,two/);
  assert.doesNotMatch(output, /Debugger (listening|attached)|inspector/i);
  assert.equal(await connects("127.0.0.1", Number(program.ports[0].split(":").pop())), false, "the debug port closed with the program");
  await ide.app.screenshot("ended");
});

test("compiled TypeScript with source maps, and a plain .js file", options, async (t) => {
  const lab = await project(t, "node cjs/main.js");
  await cp(fileURLToPath(new URL("../fixtures/node-debug", import.meta.url)), lab.root, { recursive: true });
  const line = 1 + (await readFile(join(lab.root, "src/util.ts"), "utf8")).split("\n").findIndex((text) => /return/.test(text));
  const ide = await start(t, "compiled");
  await openSolution(ide.app, lab.cln, "lab");
  await ide.breakpoint("src/util.ts", line);
  await ide.key(F5);
  await ide.at(`util.ts:${line}`);
  assert.match(await ide.section("Call stack"), /main\.ts:/, "the caller is shown in its .ts file too");
  await ide.key([SHIFT, F5]);
  await ide.ended();
  const plain = await project(t, "node plain.js");
  await openSolution(ide.app, plain.cln, "lab");
  await ide.breakpoint("plain.js", 1);
  await ide.key(F5);
  await ide.at("plain.js:1");
  await ide.key(F10);
  await ide.at("plain.js:2");
  await ide.key(F5);
  await ide.ended();
  assert.match(await ide.said(/exited with code 0/), /hello 5/);
});

test("a crash stops where it happened and reports it; then the program can be started again", options, async (t) => {
  const lab = await project(t, "node crash.ts");
  const ide = await start(t, "crash");
  await openSolution(ide.app, lab.cln, "lab");
  await ide.ed.open("crash.ts");
  for (const run of [1, 2]) {
    await ide.key(F5);
    const stop = await ide.at("crash.ts:2");
    assert.match(stop.reason, /exception/i, `run ${run}`);
    await ide.key(F5);
    await ide.ended();
    assert.match(await ide.said(/exited with code 1/), /broken on purpose/);
  }
  await ide.app.screenshot("crashed");
});

test("Pause, Stop and start again; the port is this machine's only and closes with the session", options, async (t) => {
  const lab = await project(t, "node server.ts");
  const ide = await start(t, "restart");
  await openSolution(ide.app, lab.cln, "lab");
  await ide.ed.open("server.ts");
  const outside = Object.values(networkInterfaces()).flat().filter((item) => item.family === "IPv4" && !item.internal).map((item) => item.address);
  for (const run of [1, 2, 3]) {
    await ide.key(F5);
    await ide.said(/serving \d+/);
    const running = await ide.programs();
    assert.equal(running.length, 1, `run ${run}: one program`);
    const [{ pid, ports }] = running;
    assert.equal(ports.length, 1);
    assert.match(ports[0], /^127\.0\.0\.1:\d+$/);
    const port = Number(ports[0].split(":").pop());
    assert.equal(await connects("127.0.0.1", port), true);
    for (const address of outside) assert.equal(await connects(address, port), false, "not reachable by the network address");
    const listed = await (await fetch(`http://127.0.0.1:${port}/json/list`)).text().catch(() => "");
    assert.doesNotMatch(listed, /[0-9a-f]{8}-[0-9a-f]{4}-/, "the port doesn't give out its secret address");
    if (run === 2) {
      await ide.app.wd.click(await ide.app.wd.find("//button[contains(@title,'Pause') or contains(@aria-label,'Pause')]"));
      await ide.app.waitFor("paused", async () => { const value = await ide.session(); return { done: value.status === "paused" && value.where === "server.ts:3", value }; }, 10_000, 50);
    }
    await ide.key([SHIFT, F5]);
    await ide.ended();
    await ide.app.waitFor("program gone", async () => ({ done: (await ide.programs()).length === 0 }), 5_000, 50);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
    assert.equal(await connects("127.0.0.1", port), false, `run ${run}: port closed`);
  }
});

test("if Craidd's adapter dies, the program and its port go too, and Debug works again", options, async (t) => {
  const lab = await project(t, "node server.ts");
  const ide = await start(t, "adapter-dies");
  await openSolution(ide.app, lab.cln, "lab");
  await ide.ed.open("server.ts");
  await ide.key(F5);
  await ide.said(/serving \d+/);
  const [{ ports }] = await ide.programs();
  const adapters = await ownProcesses(ide.app, /CRAIDD_NODE_DEBUG_ADAPTER/);
  assert.equal(adapters.length, 1);
  process.kill(adapters[0], "SIGKILL");
  await ide.ended();
  await ide.app.waitFor("program gone", async () => ({ done: (await ide.programs()).length === 0 }), 5_000, 50);
  assert.equal(await connects("127.0.0.1", Number(ports[0].split(":").pop())), false);
  await ide.key(F5);
  await ide.said(/serving \d+/);
  assert.equal((await ide.programs()).length, 1);
});

test("two linked windows debug the same program; stopping one leaves the other stepping", options, async (t) => {
  const lab = await project(t, "node server.ts");
  const ide = await start(t, "linked");
  const labels = [];
  for (let n = 0; n < 2; n += 1) {
    labels.push(await openSolution(ide.app, lab.cln, "lab"));
    await ide.ed.open("server.ts");
  }
  for (const label of labels) {
    await switchToLabel(ide.app, label);
    await ide.key(F5);
    await ide.said(/serving \d+/);
  }
  const both = await ide.programs();
  assert.equal(both.length, 2);
  assert.equal(new Set(both.flatMap((item) => item.ports)).size, 2, "a port each");
  // The breakpoint belongs to window 2, so window 1 keeps running.
  await ide.breakpoint("server.ts", 3);
  await ide.at("server.ts:3");
  await ide.app.screenshot("two-windows");
  await switchToLabel(ide.app, labels[0]);
  await sleep(400);
  assert.equal((await ide.session()).status, "running", "window 2's breakpoint does not stop window 1");
  // Made to belong to every window, it stops this one as well.
  await ide.app.wd.execute(`const choice = document.querySelector("select[aria-label^='Sessions for breakpoint']"); choice.value = choice.options[0].value; choice.dispatchEvent(new Event("change", { bubbles: true }));`);
  await ide.at("server.ts:3");
  await ide.key([SHIFT, F5]);
  await ide.app.waitFor("one program left", async () => { const value = await ide.programs(); return { done: value.length === 1, value }; }, 10_000, 50);
  await switchToLabel(ide.app, labels[1]);
  const ticks = async () => Number(/ticks\D*(\d+)/.exec(await ide.section("Watch"))?.[1]);
  await ide.app.wd.sendKeys(await ide.app.wd.find("//input[@placeholder='Add expression']"), "ticks" + ENTER);
  await ide.app.waitFor("ticks", async () => ({ done: Number.isInteger(await ticks()) }), 5_000, 50);
  const before = await ticks();
  await ide.key(F5);
  await ide.app.waitFor("the next tick", async () => { const value = [await ide.session(), await ticks()]; return { done: value[0].where === "server.ts:3" && value[1] > before, value }; }, 10_000, 50);
  await ide.key([SHIFT, F5]);
  await ide.app.waitFor("none left", async () => ({ done: (await ide.programs()).length === 0 }), 10_000, 50);
  // The gold button debugs both windows at once, and stops both.
  const gold = async (label) => ide.app.wd.click(await ide.app.wd.find(`//button[starts-with(@aria-label,'${label}')]`));
  await gold("Debug 2 linked");
  for (const label of labels) { await switchToLabel(ide.app, label); await ide.at("server.ts:3"); }
  assert.equal((await ide.programs()).length, 2);
  await ide.app.screenshot("gold");
  await gold("Stop 2 active linked");
  await ide.app.waitFor("both ended", async () => ({ done: (await ide.programs()).length === 0 }), 10_000, 50);
});

test("the debug configuration comes from package.json, and closing the window ends the program", options, async (t) => {
  const lab = await project(t, null, { "package.json": `{ "name": "lab", "private": true, "type": "module", "scripts": { "start": "node server.ts" } }\n` });
  const ide = await start(t, "inferred");
  const label = await openSolution(ide.app, lab.cln, "lab");
  await ide.breakpoint("server.ts", 3);
  await ide.key(F5);
  await ide.at("server.ts:3");
  await ide.app.screenshot("inferred");
  assert.equal((await ide.programs()).length, 1);
  const other = await openSolution(ide.app, lab.cln, "lab");
  await ide.app.invoke("close_linked_window", { targetLabel: label });
  await switchToLabel(ide.app, other);
  await ide.app.waitFor("program gone", async () => { const value = await ide.programs(); return { done: value.length === 0, value }; }, 10_000, 50);
});

test("no Node, and a Node that is too old, are explained", options, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "cui-bin-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const from of process.env.PATH.split(":").reverse()) {
    for (const name of await readdir(from).catch(() => [])) {
      if (/^(node|nodejs)$/.test(name)) continue;
      await rm(join(folder, name), { force: true });
      await symlink(join(from, name), join(folder, name));
    }
  }
  const lab = await project(t, "node main.ts");
  const ide = await start(t, "no-node", { PATH: folder });
  await openSolution(ide.app, lab.cln, "lab");
  await ide.ed.open("main.ts");
  await ide.key(F5);
  assert.match(await ide.said(/Node\.js was not found/), /needs Node 22\.2 or later/);
  await ide.app.screenshot("no-node");
  await writeFile(join(folder, "node"), "#!/bin/sh\necho v20.19.1\n");
  await chmod(join(folder, "node"), 0o755);
  await ide.app.invoke("scan_toolchain", { language: "typescript" });
  await ide.key(F5);
  await ide.said(/Node 20\.19\.1 is too old to debug with/);
  await ide.app.screenshot("old-node");
});
