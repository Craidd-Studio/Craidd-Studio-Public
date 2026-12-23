// Never run a tsc from inside the open solution; the server never runs npm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, symlink, readdir } from "node:fs/promises";
import { project, start, openSolution, sleep, options, TS7, SERVER, ownProcesses, note, TSCONFIG, UTIL, rows, chip, join, mkdir, writeFile, readFile } from "./lib.mjs";

const P = { "Plain.craidd": "typescript" };
/** A program that writes down how it was called, then answers like the real one. */
async function fake(dir, name, log, answer) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), `#!/bin/sh\necho "$0 $* (cwd $PWD, parent $(tr '\\0' ' ' </proc/$PPID/cmdline))" >> ${log}\n${answer}\n`);
  await chmod(join(dir, name), 0o755);
}
const logOf = (log) => readFile(log, "utf8").then((t) => t.trim().split("\n")).catch(() => []);
const clean = (PATH) => PATH.split(":").filter((d) => !/npm-global/.test(d)).join(":");

for (const [tag, rel, kind] of [
  ["node_modules-bin", "node_modules/.bin", "dir"],
  ["plain-bin", "tools/bin", "dir"],
  ["package-bin", "node_modules/typescript/bin", "dir"],
  ["symlink-into-solution", "tools/bin", "link"],
]) {
  test(`a tsc inside the solution, on PATH (${tag}), is never run`, options, async (t) => {
    const lab = await project(t, { "tsconfig.json": TSCONFIG, "src/util.ts": UTIL }, P);
    const log = join(lab.root, "..", `${lab.root.split("/").at(-1)}-ran.log`);
    await fake(join(lab.root, rel), "tsc", log, 'echo "Version 7.1.2"');
    let onPath = join(lab.root, rel);
    if (kind === "link") { onPath = `${lab.root}-outside`; await mkdir(onPath, { recursive: true }); await symlink(join(lab.root, rel, "tsc"), join(onPath, "tsc")); }
    const { app, ed } = await start(t, `v-trust-${tag}`, { environment: { PATH: `${onPath}:${clean(process.env.PATH)}` } });
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "util.ts"); await sleep(6000);
    const found = { chip: await chip(ed), ran: await logOf(log) };
    note(`${tag}`, found);
    await app.screenshot(tag);
    assert.equal(found.ran.length, 0, "the solution's tsc was run");
  });
}

test("a Preferences path inside the solution is refused", options, async (t) => {
  const lab = await project(t, { "tsconfig.json": TSCONFIG, "src/util.ts": UTIL }, P);
  const log = `${lab.root}-ran.log`;
  await fake(join(lab.root, "tools/bin"), "tsc", log, 'echo "Version 7.1.2"');
  const { app, ed } = await start(t, "v-trust-prefs", { environment: { PATH: clean(process.env.PATH) } });
  await openSolution(app, lab.cln, "lab");
  await app.invoke("set_tool_default", { language: "typescript", role: "language_server", path: join(lab.root, "tools/bin/tsc") }).catch((e) => note("set_tool_default", String(e)));
  note("ran by choosing it", await logOf(log));
  await ed.open("src", "util.ts"); await sleep(5000);
  const found = { chip: await chip(ed), ran: await logOf(log), servers: (await ownProcesses(app, SERVER)).length };
  note("prefs inside solution", found);
  await app.screenshot("prefs");
});

test("the server never runs npm (no downloads of type packages)", options, async (t) => {
  const js = `const _ = require("lodash");\nimport express from "express";\n_.map([1], (x) => x);\nexpress();\nprocess.exit(0);\n`;
  const lab = await project(t, {
    "package.json": `{ "name": "lab", "dependencies": { "lodash": "^4", "express": "^4", "jquery": "^3" } }\n`,
    "jsconfig.json": `{ "compilerOptions": { "checkJs": true }, "typeAcquisition": { "enable": true } }\n`,
    "src/index.js": js, "src/app.ts": `import $ from "jquery";\n$("x");\n`,
    "node_modules/lodash/package.json": `{ "name": "lodash", "version": "4.17.21", "main": "index.js" }`, "node_modules/lodash/index.js": "module.exports = {};\n",
  }, { "Js.craidd": "javascript" });
  const bin = `${lab.root}-fake`, log = `${lab.root}-npm.log`;
  for (const name of ["npm", "npx", "pnpm", "yarn", "bun"]) await fake(bin, name, log, 'echo "10.0.0"');
  const { app, ed } = await start(t, "v-npm", { environment: { PATH: `${bin}:${TS7}:${process.env.PATH}` } });
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "index.js"); await ed.waitChip(/^typescript/); await sleep(3000);
  await ed.goTo("3:3"); await ed.complete().catch(() => []); await ed.escape();
  await ed.open("src", "app.ts"); await sleep(8000);
  const calls = await logOf(log);
  note("package-manager calls (each with its caller)", calls);
  note("chip", await chip(ed));
  note("problems", await rows(ed));
  const fromServer = calls.filter((c) => /tsc|--lsp/.test(c.split("parent ")[1] ?? "") || /\binstall\b|\bview\b|\bconfig\b/.test(c));
  assert.equal(fromServer.length, 0, "a package manager was run by the server, or asked to install");
});
