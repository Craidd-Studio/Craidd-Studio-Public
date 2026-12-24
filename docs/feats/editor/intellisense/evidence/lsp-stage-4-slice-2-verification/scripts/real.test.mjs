// Real projects on disposable Git copies: the list, the diff, the type check, and every byte after Revert.
// CRAIDD_COPY=<Git clone of this repository under /tmp, with node_modules and a committed lab.cln>
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { cp, readdir } from "node:fs/promises";
import { project, start, openSolution, sleep, options, note, snapshot, differ, leftovers, typeCheck, at, ask, apply, revert, saveTab, tabs, readFile, writeFile, mkdtemp, tmpdir, join } from "./lib.mjs";

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });

/** Rename in the IDE, compare, Revert, save, compare again. `open` lists files to open first as path segments; the last is where F2 is pressed. */
async function round(app, ed, root, title, { where, name, old }, clean, between, check = () => typeCheck(root)) {
  const list = await ask(app, ed, where, name);
  if (!/Nothing has been changed yet/.test(list)) { note(title, { refused: list.replace(/\s+/g, " ").slice(0, 400) }); await ed.press("Cancel").catch(() => ed.press("Close")); return; }
  const listed = [...list.matchAll(/^((?:[\w.@-]+\/)*[\w.@-]+\.(?:tsx?|jsx?|mjs|cjs))$/gm)].map((m) => m[1]).sort();
  const open = [...list.matchAll(/^(\S+)\n\s*open$/gm)].map((m) => m[1]);
  const before = check();
  const said = await apply(app, ed);
  if (!/Renamed/.test(said)) { note(title, { said: said.replace(/\s+/g, " ").slice(0, 400) }); await ed.press("Cancel"); return; }
  for (const f of open) await saveTab(app, ed, f.split("/").pop());
  const changed = git(root, "status", "--porcelain").split("\n").filter(Boolean).map((l) => l.slice(3)).sort();
  const diff = git(root, "diff", "-U0");
  const plus = diff.split("\n").filter((l) => /^\+(?!\+\+)/.test(l)), minus = diff.split("\n").filter((l) => /^-(?!--)/.test(l));
  const only = plus.length === minus.length && plus.every((l, i) => l.slice(1).replace(new RegExp(`\\b${old}: ${name}\\b|\\b${name}: ${old}\\b|\\b${name} as ${old}\\b`, "g"), old).replace(new RegExp(`\\b${name}\\b`, "g"), old) === minus[i].slice(1));
  const after = check();
  note(title, { header: /\d+ edits? in \d+ files?/.exec(list)?.[0], listed: listed.length, open, changed: changed.length, listMatches: JSON.stringify(listed) === JSON.stringify(changed), onlyTheName: only, errorsBefore: before.trim() || "none", errorsAfter: after.trim().slice(0, 600) || "none", leftovers: (await leftovers(root)).length });
  if (JSON.stringify(listed) !== JSON.stringify(changed)) note(`${title} lists`, { listed, changed });
  if (!only) note(`${title} diff`, { plus: plus.slice(0, 12), minus: minus.slice(0, 12) });
  await app.screenshot(title.replace(/\W+/g, "-"));
  if (between) await between();
  const back = await revert(app, ed);
  note(`${title} revert`, back.replace(/\s+/g, " ").slice(0, 300) || "(panel gone)");
  for (const f of open) await saveTab(app, ed, f.split("/").pop());
  note(`${title} after revert and save`, { differs: differ(clean, await snapshot(root)), gitStatus: git(root, "status", "--porcelain").trim() || "clean" });
  await sleep(2000);
}

test("Craidd's own source", { timeout: 600_000, skip: process.env.CRAIDD_COPY ? false : "set CRAIDD_COPY" }, async (t) => {
  const root = process.env.CRAIDD_COPY;
  if (!root.startsWith("/tmp/")) throw new Error("only a scratch copy");
  const { app, ed } = await start(t, "v2-craidd");
  await openSolution(app, join(root, "lab.cln"), "lab");
  await ed.open("src", "App.tsx"); await ed.waitChip(/^typescript$/);
  await ed.open("src", "store", "solutionStore.ts"); await ed.waitChip(/^typescript$/); await sleep(5000);
  const clean = await snapshot(root);
  const read = (p) => readFile(join(root, p), "utf8");
  const store = await read("src/store/solutionStore.ts");
  await round(app, ed, root, "useSolution", { where: at(store, "export const useSolution", 1, 13), name: "useOpenSolution", old: "useSolution" }, clean);
  await ed.open("src", "types", "project.ts"); await ed.waitChip(/^typescript$/); await sleep(2000);
  const types = await read("src/types/project.ts");
  await round(app, ed, root, "EditorTab type", { where: at(types, "export type EditorTab", 1, 12), name: "WorkspaceTab", old: "EditorTab" }, clean);
  await round(app, ed, root, "isFileTab", { where: at(types, "const isFileTab", 1, 6), name: "isDocumentTab", old: "isFileTab" }, clean);
  await round(app, ed, root, "fileId property", { where: at(types, "fileId:"), name: "documentKey", old: "fileId" }, clean);
  await ed.open("src", "lib", "lsp", "providers.ts"); await ed.waitChip(/^typescript$/); await sleep(2000);
  const providers = await read("src/lib/lsp/providers.ts");
  await round(app, ed, root, "providerAvailable, which Node tests import", { where: at(providers, "function providerAvailable", 1, 9), name: "providerReady", old: "providerAvailable" }, clean, async () => {
    let out = "";
    try { execFileSync("node", ["--test", "tests/lspCompletion.test.mjs", "tests/lspDocuments.test.mjs", "tests/lspProviders.test.mjs", "tests/lspSignatureHelp.test.mjs"].filter((a, i) => i < 1 || true), { cwd: root, encoding: "utf8", stdio: "pipe" }); out = "pass"; }
    catch (error) { out = String(error.stdout).split("\n").filter((l) => /SyntaxError|providerAvailable|^# fail|^ℹ fail/.test(l)).slice(0, 5).join(" | "); }
    note("Node tests while renamed", out);
    note("uses of the old name left", git(root, "grep", "-lw", "providerAvailable", "--", "src", "tests").trim().split("\n"));
  });
});

test("a wizard Tauri project", { timeout: 600_000 }, async (t) => {
  const { app, ed } = await start(t, "v2-wizard");
  const parent = await mkdtemp(join(tmpdir(), "cui-v-wiz-"));
  const request = { templateId: "rust-tauri-react", name: "wizapp", parent, setupConfigs: false, dotnetFramework: "net8.0", solutionPath: null };
  const plan = await app.invoke("preview_project_creation", { request });
  const made = await app.invoke("create_project_from_template", { request, expectedToken: plan.token });
  const root = made.destination;
  try { execFileSync("npm", ["install", "--offline", "--no-audit", "--no-fund"], { cwd: root, stdio: "pipe", timeout: 120_000 }); note("install", "npm install --offline"); }
  catch { await cp(join(process.cwd(), "node_modules"), join(root, "node_modules"), { recursive: true, verbatimSymlinks: true }); note("install", "packages copied from the repository copy"); }
  execFileSync("git", ["init", "-q", root]); await writeFile(join(root, ".gitignore"), "node_modules\n");
  git(root, "add", "-A"); git(root, "-c", "user.name=scratch", "-c", "user.email=scratch@localhost", "commit", "-qm", "scratch");
  const source = await readFile(join(root, "src/main.tsx"), "utf8");
  note("main.tsx", JSON.stringify(source));
  await openSolution(app, made.solutionPath, "wizapp");
  await ed.open("src", "main.tsx"); await ed.waitChip(/^typescript/); await sleep(4000);
  const clean = await snapshot(root);
  const names = [...source.matchAll(/(?:function|const)\s+\[?(\w+)/g)].map((m) => m[1]);
  note("names", names);
  for (const old of names.slice(0, 3)) await round(app, ed, root, `wizard ${old}`, { where: at(source, old, 1), name: `${old}Renamed`, old }, clean);
});

const JS = {
  "web/tsconfig.json": `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler", "jsx": "preserve" }, "include": ["src"] }\n`,
  "web/src/util.ts": `export function addNumbers(first: number, second: number) {\n  return first + second;\n}\n`,
  "web/src/use.ts": `import { addNumbers } from "./util";\nexport const total = addNumbers(1, 2);\n`,
  "web/src/def.ts": `export default class Widget {}\n`,
  "web/src/usedef.ts": `import Widget from "./def";\nexport * as all from "./def";\nexport const w = new Widget();\n`,
  "tool/jsconfig.json": `{ "compilerOptions": { "checkJs": true, "noEmit": true, "module": "nodenext", "moduleResolution": "nodenext" } }\n`,
  "tool/helper.js": `/** @param {number} n */\nexport function twice(n) { return n * 2; }\n`,
  "tool/main.js": `import { twice } from "./helper.js";\nexport const a = twice(1);\nexport const b = { twice };\n`,
  "tool/other.mjs": `import { twice } from "./helper.js";\nexport const c = twice(3);\n`,
  "tool/common.cjs": `function thrice(n) { return n * 3; }\nmodule.exports = { thrice };\n`,
  "tool/need.cjs": `const { thrice } = require("./common.cjs");\nthrice(1);\nconst lib = require("./common.cjs");\nlib.thrice(2);\n`,
};
test("plain TypeScript and JavaScript projects in one Git copy", { timeout: 600_000 }, async (t) => {
  const lab = await project(t, JS, { "web/Web.craidd": "typescript", "tool/Tool.craidd": "javascript" });
  const root = lab.root;
  execFileSync("git", ["init", "-q", root]); git(root, "add", "-A"); git(root, "-c", "user.name=scratch", "-c", "user.email=scratch@localhost", "commit", "-qm", "scratch");
  const { app, ed } = await start(t, "v2-js");
  await openSolution(app, lab.cln, "lab");
  const check = () => `${typeCheck(join(root, "web"))}${typeCheck(join(root, "tool/jsconfig.json"))}`;
  note("errors at the start", check().trim() || "none");
  const clean = await snapshot(root);
  for (const [dir, file, needle, name] of [["web/src", "util.ts", "addNumbers", "sum"], ["web/src", "def.ts", "Widget", "Gadget"], ["tool", "helper.js", "twice(n)", "double"], ["tool", "common.cjs", "thrice(n)", "triple"], ["tool", "need.cjs", "lib.thrice", "triple"]]) {
    await ed.open(...dir.split("/"), file); await ed.waitChip(/^typescript/); await sleep(2500);
    const skip = needle.startsWith("lib.") ? 4 : 0;
    await round(app, ed, root, `${file} ${needle}`, { where: at(JS[`${dir}/${file}`], needle, 1, skip), name, old: needle.replace(/^lib\./, "").replace(/\(.*/, "") }, clean, undefined, check);
  }
});
