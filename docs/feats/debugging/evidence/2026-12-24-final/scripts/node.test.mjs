// Node debugging in the real IDE with programs written for this check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, rm, symlink, writeFile, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { project, note, flat, watch, condition, pause, status, ownListeners, listeners, shot, openSolution, ownProcesses, switchToLabel, connects, start, sleep, F5, F9, F10, F11, SHIFT, ESCAPE } from "./lib.mjs";
import { browserTries, handshake } from "./web.mjs";

const PROGRAM = /node --inspect-wait/;
const only = (name) => ({ timeout: 200_000, skip: process.env.ONLY && !name.match(process.env.ONLY) ? true : false });
const portOf = (ports) => Number(ports[0].split(":").pop());
const gone = (ide) => ide.app.waitFor("program gone", async () => { const value = await ide.programs(); return { done: value.length === 0, value }; }, 10_000, 100);

const STORE = `export interface Line { sku: string; units: number }

export class Basket {
  private lines: Line[] = [];
  add(line: Line): void {
    this.lines.push(line);
  }
  count(): number {
    let units: number = 0;
    for (const line of this.lines) units += line.units;
    return units;
  }
}

export async function later(value: number): Promise<number> {
  await new Promise((resolve) => setTimeout(resolve, 30));
  return value * 3;
}
`;
const APP = `import { Basket, later } from "./store.ts";
import type { Line } from "./store.ts";

const basket = new Basket();
const incoming: Line[] = [{ sku: "a-1", units: 4 }, { sku: "b-2", units: 7 }, { sku: "c-3", units: 1 }];
for (const line of incoming) {
  basket.add(line);
}

async function main(): Promise<void> {
  const units = basket.count();
  const tripled = await later(units);
  console.log("units", units, "tripled", tripled);
  console.error("to stderr", process.env.FLAVOUR ?? "none");
  process.exitCode = 3;
}

await main();
`;
const SERVER = `let beats: number = 0;
const seen = new Map<string, number>([["x", 1]]);
setInterval(() => {
  beats += 1;
  seen.set("x", beats);
}, 80);
console.log("serving", process.pid);
`;

test("ts: run directly, a second module, steps across await, condition, values, output, exit code", only("ts"), async (t) => {
  const lab = await project({ "src/app.ts": APP, "src/store.ts": STORE }, { method: "node", command: "node src/app.ts" });
  const ide = await start(t, "v-node-ts", PROGRAM);
  await openSolution(ide.app, lab.cln, "lab");
  await ide.breakpoint("src/store.ts", 6);
  await condition(ide, 6, "line.units > 5");
  await ide.breakpoint("src/app.ts", 12);
  await ide.key(F5);
  await ide.at("store.ts:6");
  note("condition stop stack", flat(await ide.section("Call stack")));
  note("condition stop variables", flat(await ide.section("Variables")));
  note("watch map", await watch(ide, "line.sku + ':' + this.lines.length", /b-2:1/));
  await shot(ide, "node-ts-condition");
  await ide.key([SHIFT, F11]);
  await sleep(1200); note("step out of add", await ide.session());
  await ide.key(F5);
  await ide.at("app.ts:12");
  await ide.key(F10);
  await ide.at("app.ts:13");
  note("step over await", flat(await ide.section("Variables")));
  await ide.ed.goTo("13:25"); note("hover", flat(await ide.ed.hover())); await ide.app.wd.keys(ESCAPE);
  await ide.key(F5);
  await ide.ended();
  note("end", await ide.session());
  note("output", flat((await ide.said(/exited with code 3/)).slice(-400)));
  await gone(ide);
});

test("compiled: tsc with source maps, stops in .ts; a source newer than its build is said", only("compiled"), async (t) => {
  const lab = await project({ "src/app.ts": APP.replaceAll(".ts\";", ".js\";"), "src/store.ts": STORE,
    "package.json": `{ "name": "l", "private": true, "type": "module" }\n`,
    "tsconfig.json": `{ "compilerOptions": { "target": "es2022", "module": "nodenext", "outDir": "out", "rootDir": "src", "sourceMap": true, "types": [] }, "include": ["src"] }\n` }, { method: "node", command: "node out/app.js" });
  const tsc = join(process.cwd(), "node_modules/.bin/tsc");
  try { execFileSync(tsc, ["-p", "."], { cwd: lab.root }); } catch (error) { note("tsc said", flat(error.stdout)); }
  const ide = await start(t, "v-node-compiled", PROGRAM);
  await openSolution(ide.app, lab.cln, "lab");
  await ide.breakpoint("src/store.ts", 10);
  await ide.key(F5);
  await ide.at("store.ts:10");
  note("stack", flat(await ide.section("Call stack")));
  note("variables", flat(await ide.section("Variables")));
  await ide.key(F11); await ide.at("store.ts:11"); // The whole loop is one line.
  note("after step in", flat(await ide.section("Variables")));
  await ide.ed.goTo("10"); await ide.key(F9); await ide.key(F10); await ide.at("app.ts:12");
  note("after loop", flat(await ide.section("Variables")));
  await shot(ide, "node-compiled");
  await ide.key([SHIFT, F5]); await ide.ended(); await gone(ide);
  await sleep(1100);
  await writeFile(join(lab.root, "src/store.ts"), `// changed after the build\n${STORE}`);
  await ide.key(F5);
  await ide.said(/exited with code 3/, 20_000);
  note("stale build output", flat((await ide.output()).slice(-600)));
});

test("js: plain JavaScript, and another real Node named in the command", only("js"), async (t) => {
  const js = `"use strict";\nconst words = ["one", "two", "three"];\nlet length = 0;\nfor (const word of words) length += word.length;\nconsole.log(process.version, length);\n`;
  const lab = await project({ "tool.js": js }, { method: "node", command: "node tool.js" });
  const ide = await start(t, "v-node-js", PROGRAM);
  await openSolution(ide.app, lab.cln, "lab");
  await ide.breakpoint("tool.js", 4);
  await ide.key(F5); await ide.at("tool.js:4");
  note("variables", flat(await ide.section("Variables")));
  await ide.key(F10); await sleep(600); note("step", await ide.session());
  await ide.ed.goTo("4"); await ide.key(F9);
  await ide.key(F5); await ide.ended();
  note("output", flat((await ide.said(/exited with code 0/)).slice(-200)));
  const named = await project({ "tool.js": js }, { method: "node", command: "/usr/bin/node tool.js" });
  await openSolution(ide.app, named.cln, "lab");
  await ide.ed.open("tool.js");
  await ide.key(F5); await ide.ended();
  note("named /usr/bin/node", flat((await ide.said(/exited with code 0/)).slice(-200)));
});

const CRASHES = {
  sync: ["deep.ts", `function inner(n: number): number {\n  if (n > 2) throw new TypeError("too deep " + n);\n  return inner(n + 1);\n}\ninner(0);\n`],
  rejection: ["rej.ts", `async function load(): Promise<void> {\n  await new Promise((r) => setTimeout(r, 20));\n  throw new Error("load failed");\n}\nsetTimeout(() => { void load(); }, 20);\n`],
  esmtop: ["top.ts", `export const a = 1;\nconsole.log("before");\nthrow new Error("top level");\n`],
  syntax: ["bad.ts", `const a: number = ;\n`],
  nofile: ["other.ts", `console.log(1);\n`],
};
for (const [name, [file, text]] of Object.entries(CRASHES)) {
  test(`crash: ${name}`, only(`crash ${name}`), async (t) => {
    const lab = await project({ [file]: text }, { method: "node", command: `node ${name === "nofile" ? "missing.ts" : file}` });
    const ide = await start(t, `v-node-crash-${name}`, PROGRAM);
    await openSolution(ide.app, lab.cln, "lab");
    await ide.ed.open(file);
    await ide.key(F5);
    const state = await ide.app.waitFor("paused or over", async () => { const s = await ide.session(); const out = await ide.output(); return { done: s.status === "paused" || /exited with code/.test(out), value: s }; }, 20_000, 200);
    note(`${name} state`, state);
    if (state.status === "paused") { note("stack", flat(await ide.section("Call stack"))); await shot(ide, `node-crash-${name}`); await ide.key(F5); }
    await ide.ended();
    note("output", flat((await ide.said(/exited with code/)).slice(-500)));
    await gone(ide);
  });
}

test("port: address, browser, forged origin and host, and closed after every kind of end", only("port"), async (t) => {
  const lab = await project({ "srv.ts": SERVER }, { method: "node", command: "node srv.ts" });
  const ide = await start(t, "v-node-port", PROGRAM);
  const label = await openSolution(ide.app, lab.cln, "lab");
  await ide.ed.open("srv.ts");
  note("listening before Debug", await ownListeners(ide));
  const outside = Object.values(networkInterfaces()).flat().filter((i) => !i.internal).map((i) => i.address);
  const begin = async () => {
    await ide.key(F5); await status(ide, /running/);
    return ide.app.waitFor("a port", async () => { const [p] = await ide.programs(); return { done: p?.ports.length > 0, value: p }; }, 10_000, 100);
  };
  const closed = async (program, how) => {
    await gone(ide);
    const open = listeners().filter((l) => l.address.endsWith(`:${portOf(program.ports)}`));
    note(`after ${how}`, { listening: open, connects: await connects("127.0.0.1", portOf(program.ports)) });
    assert.equal(open.length, 0);
  };
  let program = await begin();
  const port = portOf(program.ports);
  note("ports", { program: program.ports, all: await ownListeners(ide) });
  for (const address of outside.filter((a) => !a.includes(":") )) assert.equal(await connects(address, port), false);
  note("json/list", await fetch(`http://127.0.0.1:${port}/json/list`).then(async (r) => `${r.status} ${flat(await r.text())}`, (e) => String(e)));
  note("browser", await browserTries(port, ["/", "/json"]));
  note("handshake no id", await handshake(port, "/", { Origin: "http://evil.example" }));
  note("forged host", await fetch(`http://127.0.0.1:${port}/json/version`, { headers: {} }).then(async (r) => `${r.status}`, (e) => String(e)));
  note("still debugging", await ide.session());
  await ide.key([SHIFT, F5]); await ide.ended(); await closed(program, "Stop while running");
  await ide.breakpoint("srv.ts", 4);
  program = await begin().catch(async () => (await ide.programs())[0]);
  await ide.at("srv.ts:4");
  await ide.key([SHIFT, F5]); await ide.ended(); await closed(program, "Stop while paused");
  await ide.ed.goTo("4"); await ide.key(F9);
  for (let n = 0; n < 4; n += 1) { await ide.key(F5); await sleep(n * 120); await ide.key([SHIFT, F5]); await sleep(1500); }
  note("after four quick F5 / Shift+F5", { session: await ide.session(), programs: await ide.programs() });
  program = await begin();
  process.kill(program.pid, "SIGKILL"); await ide.ended(); await closed(program, "program killed");
  program = await begin();
  const [adapter] = await ownProcesses(ide.app, /CRAIDD_NODE_DEBUG_ADAPTER/);
  process.kill(adapter, "SIGKILL"); await ide.ended(); await closed(program, "adapter killed");
  program = await begin();
  const other = await openSolution(ide.app, lab.cln, "lab");
  await ide.app.invoke("close_linked_window", { targetLabel: label });
  await switchToLabel(ide.app, other);
  await closed(program, "IDE window closed");
  await ide.ed.open("srv.ts");
  program = await begin();
  const host = await ide.app.hostIdentity();
  ide.app.crashed = true;
  process.kill(host.pid, "SIGKILL"); // The Craidd this test started.
  await sleep(2500);
  note("after Craidd killed", { listening: listeners().filter((l) => l.address.endsWith(`:${portOf(program.ports)}`)), alive: (() => { try { process.kill(program.pid, 0); return true; } catch { return false; } })() });
});

test("linked: two windows, different programs, Stop and breakpoints stay their own", only("linked"), async (t) => {
  const one = await project({ "srv.ts": SERVER }, { method: "node", command: "node srv.ts" });
  const two = await project({ "srv.ts": SERVER }, { method: "node", command: "node srv.ts" });
  const ide = await start(t, "v-node-linked", PROGRAM);
  const labels = [];
  for (const lab of [one, two]) { labels.push(await openSolution(ide.app, lab.cln, "lab")); await ide.ed.open("srv.ts"); }
  for (const label of labels) { await switchToLabel(ide.app, label); await ide.key(F5); await status(ide, /running/); }
  await ide.app.waitFor("two", async () => ({ done: (await ide.programs()).filter((p) => p.ports.length).length === 2 }), 10_000, 100);
  await switchToLabel(ide.app, labels[0]); await ide.breakpoint("srv.ts", 4); await ide.at("srv.ts:4");
  await switchToLabel(ide.app, labels[1]); await sleep(500);
  note("window 2 while 1 paused", await ide.session());
  await switchToLabel(ide.app, labels[0]); await ide.key([SHIFT, F5]); await ide.ended();
  await switchToLabel(ide.app, labels[1]); note("window 2 after Stop of 1", { session: await ide.session(), programs: await ide.programs() });
  await pause(ide); await status(ide, /paused/); note("window 2 pause", await ide.session());
  await ide.key([SHIFT, F5]); await gone(ide);
});

test("nonode: missing, too old, not a Node", only("nonode"), async (t) => {
  const bin = await mkdtemp(join(tmpdir(), "bin-"));
  for (const from of process.env.PATH.split(":").reverse()) for (const name of await readdir(from).catch(() => [])) {
    if (/^(node|nodejs)$/.test(name)) continue;
    await rm(join(bin, name), { force: true }); await symlink(join(from, name), join(bin, name)).catch(() => {});
  }
  const lab = await project({ "srv.ts": SERVER }, { method: "node", command: "node srv.ts" });
  const ide = await start(t, "v-node-none", PROGRAM, { PATH: bin });
  await openSolution(ide.app, lab.cln, "lab");
  await ide.ed.open("srv.ts");
  const attempt = async (what, pattern) => { await ide.key(F5); note(what, flat((await ide.said(pattern, 15_000)).slice(-400))); await shot(ide, `node-${what.replaceAll(" ", "-")}`); note(`${what} session`, await ide.session()); };
  await attempt("no Node", /not found/);
  for (const [what, version, pattern] of [["old Node", "v20.11.0", /too old/], ["22.1", "v22.1.0", /22\.1\.0 is too old/], ["not Node", "hello", /does not look like Node/]]) {
    await writeFile(join(bin, "node"), `#!/bin/sh\necho ${version}\n`); await chmod(join(bin, "node"), 0o755);
    await ide.app.invoke("scan_toolchain", { language: "typescript" });
    await attempt(what, pattern);
  }
});

const OPTIONS = {
  flag: { command: "node --inspect=0.0.0.0:9339 srv.ts" },
  portflag: { command: "node --inspect-port 0.0.0.0:9339 srv.ts" },
  envfile: { command: "node --env-file=.env srv.ts", files: { ".env": `NODE_OPTIONS="--inspect=0.0.0.0:9339"\nA=1\n` } },
};
for (const [name, set] of Object.entries(OPTIONS)) {
  test(`extra ${name}: inspector options cannot open the port to other computers`, only(`extra ${name}`), async (t) => {
    const lab = await project({ "srv.ts": SERVER, ...set.files }, { method: "node", command: set.command });
    const ide = await start(t, `v-node-${name}`, /srv\.ts/);
    await openSolution(ide.app, lab.cln, "lab");
    await ide.ed.open("srv.ts");
    await ide.key(F5); await sleep(3000);
    note(`${name}`, { session: await ide.session(), listening: (await ide.programs()).flatMap((p) => p.ports), output: flat((await ide.output()).slice(-350)) });
    await ide.key([SHIFT, F5]); await gone(ide);
  });
}

test("extra children: a worker and a child process run and end with Stop", only("extra children"), async (t) => {
  const lab = await project({ "main.mjs": `import { Worker } from "node:worker_threads";\nimport { spawn } from "node:child_process";\nconst w = new Worker(new URL("./work.mjs", import.meta.url));\nw.on("message", (m) => console.log("from worker", m));\nconst c = spawn(process.execPath, ["child.mjs"], { stdio: "inherit" });\nsetInterval(() => {}, 100);\n`,
    "work.mjs": `import { parentPort } from "node:worker_threads";\nparentPort.postMessage("done");\n`, "child.mjs": `console.log("child ran");\nsetInterval(() => {}, 100);\n` }, { method: "node", command: "node main.mjs" });
  const ide = await start(t, "v-node-children", /(main|child)\.mjs/);
  await openSolution(ide.app, lab.cln, "lab");
  await ide.ed.open("main.mjs");
  await ide.key(F5); await sleep(3000);
  const running = await ide.programs();
  note("processes", running);
  note("output", flat((await ide.output()).slice(-300)));
  await ide.key([SHIFT, F5]); await sleep(2000);
  note("left after Stop", running.filter((p) => { try { process.kill(p.pid, 0); return true; } catch { return false; } }));
});

for (const [name, command, file] of [["tsx", "node view.tsx", "view.tsx"], ["npm", "npm run dev", "srv.ts"]]) {
  test(`extra ${name}: refused with a message`, only(`extra ${name}`), async (t) => {
    const lab = await project({ [file]: name === "tsx" ? "export {};\n" : SERVER, "package.json": `{"name":"l","scripts":{"dev":"node srv.ts"}}` }, { method: "node", command });
    const ide = await start(t, `v-node-${name}`, /srv\.ts/);
    await openSolution(ide.app, lab.cln, "lab");
    await ide.ed.open(file);
    await ide.key(F5); await sleep(2500);
    note(name, { session: (await ide.session()).status, output: flat((await ide.output()).slice(-300)) });
  });
}
