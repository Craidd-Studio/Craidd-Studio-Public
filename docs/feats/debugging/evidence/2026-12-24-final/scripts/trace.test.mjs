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

test("trace: stepping in a compiled for-loop, key by key", only("trace"), async (t) => {
  const lab = await project({ "src/app.ts": APP.replaceAll(".ts\";", ".js\";"), "src/store.ts": STORE,
    "package.json": `{ "name": "l", "private": true, "type": "module" }\n`,
    "tsconfig.json": `{ "compilerOptions": { "target": "es2022", "module": "nodenext", "outDir": "out", "rootDir": "src", "sourceMap": true, "types": [] }, "include": ["src"] }\n` }, { method: "node", command: "node out/app.js" });
  try { execFileSync(join(process.cwd(), "node_modules/.bin/tsc"), ["-p", "."], { cwd: lab.root }); } catch {}
  const ide = await start(t, "v-node-trace", PROGRAM);
  await openSolution(ide.app, lab.cln, "lab");
  await ide.breakpoint("src/store.ts", 10);
  await ide.key(F5);
  await ide.at("store.ts:10");
  const seen = async (what, key) => {
    await ide.key(key); const trail = [];
    for (let i = 0; i < 30; i++) { const x = await ide.session(); const v = `${x.status} ${x.where} ${x.reason}`; if (trail.at(-1) !== v) trail.push(v); await sleep(40); }
    note(what, { trail, variables: flat(await ide.section("Variables")).slice(0, 90) });
  };
  await seen("F11", F11);
  await ide.ed.goTo("10"); await ide.key(F9);
  note("breakpoints after removing", flat(await ide.app.wd.execute("return document.body.innerText.match(/BREAKPOINTS[^\\n]*/i)?.[0] ?? '';")));
  for (let n = 1; n <= 8; n++) { if ((await ide.session()).status !== "paused") break; await seen(`F10 number ${n}`, F10); }
});
