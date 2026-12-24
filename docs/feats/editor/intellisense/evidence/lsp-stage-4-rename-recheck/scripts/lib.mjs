// Shared by the slice 2 verification scripts. Run from a scratch copy of the repository (see ../README.md).
import { mkdtemp, mkdir, rm, writeFile, readFile, readdir, stat, lstat, readlink, chmod, symlink, unlink, rename } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { launch, openSolution, switchToLabel } from "../../../../../../../tests/ui/lib/harness.mjs";
import { editorOf, ownProcesses, sleep, F2 } from "../../../../../../../tests/ui/lib/editor.mjs";
import { WebDriver } from "../../../../../../../tests/ui/lib/webdriver.mjs";
export { launch, openSolution, switchToLabel, ownProcesses, sleep, WebDriver, F2, join, mkdtemp, mkdir, rm, writeFile, readFile, chmod, symlink, unlink, rename, stat, tmpdir, readlink };

export const TS7 = process.env.CRAIDD_TEST_TS7;
export const options = { timeout: 300_000 };
export const note = (tag, data) => console.log(`# ${tag}: ${typeof data === "string" ? data.replace(/\n/g, " | ") : JSON.stringify(data)}`);
export const P = { "Plain.craidd": "typescript" };
export const TSCONFIG = `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler", "jsx": "preserve", "allowJs": true, "checkJs": true, "target": "es2022" }, "include": ["src"] }\n`;

export async function project(t, files, projects = P) {
  const root = await mkdtemp(join(tmpdir(), "cui-v-"));
  if (!process.env.KEEP) t.after(async () => { execFileSync("chmod", ["-R", "u+w", root]); await rm(root, { recursive: true, force: true }); });
  const all = { "tsconfig.json": TSCONFIG, ...files, "lab.cln": `[solution]\nname = "lab"\nversion = "1.0"\nprojects = [${Object.keys(projects).map((p) => `"${p}"`).join(", ")}]\n` };
  for (const [path, language] of Object.entries(projects)) all[path] = `[project]\nname = "${basename(path, ".craidd")}"\nlanguage = "${language}"\nroot = "."\n`;
  for (const [path, text] of Object.entries(all)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
  return { root, cln: join(root, "lab.cln"), write: async (path, text) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }, read: (path) => readFile(join(root, path), "utf8"), path: (p) => join(root, p) };
}
export async function start(t, name) {
  const app = await launch(name, { environment: { PATH: `${TS7}:${process.env.PATH}` } });
  t.after(() => app.close());
  return { app, ed: editorOf(app) };
}

/** Every file under root: content hash and mode. Links by their target. */
export async function snapshot(root) {
  const out = {};
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name), name = relative(root, path);
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      if (entry.isSymbolicLink()) out[name] = `link ${await readlink(path)}`;
      else if (entry.isDirectory()) await walk(path);
      else out[name] = `${((await lstat(path)).mode & 0o7777).toString(8)} ${createHash("sha256").update(await readFile(path)).digest("hex").slice(0, 16)}`;
    }
  };
  await walk(root);
  return out;
}
export const differ = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
export const leftovers = async (root) => Object.keys(await snapshot(root)).filter((k) => k.includes(".craidd-save"));
export const typeCheck = (root) => { if (typeof root === "function") return root(); try { return execFileSync(join(TS7, "tsc"), ["-p", root, "--noEmit"], { encoding: "utf8" }); } catch (error) { return error.stdout; } };

/** line:column of the n-th `needle`; `skip` characters into it. */
export function at(text, needle, n = 1, skip = 0) {
  let index = -1;
  for (let i = 0; i < n; i += 1) { index = text.indexOf(needle, index + 1); if (index < 0) throw new Error(`no ${needle} #${n}`); }
  const head = text.slice(0, index + skip).replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  return `${head.length}:${head.at(-1).length + 1}`;
}
/** F2 at `where`, type `name`, Enter; whatever the dialog then says. */
export async function ask(app, ed, where, name, expect = /Nothing has been changed yet|not |cannot|outside|unsaved|read-only|Try again|need|already|changed|installed|not declared/i) {
  await ed.escape();
  await ed.goTo(where); await app.wd.keys(F2);
  await ed.waitRename(/^Rename /);
  await sleep(200);
  await app.wd.keys(...name); await app.wd.keys(WebDriver.KEYS.ENTER);
  await sleep(150);
  return app.waitFor(`rename answer for ${name}`, async () => {
    const value = await ed.renaming();
    return { done: !/Finding every use/.test(value) && (/Nothing has been changed yet|not available/.test(value) || value.split("\n").length > 3), value };
  }, 30_000, 50);
}
export const buttons = (app) => app.wd.execute(`return [...document.querySelectorAll("[role=dialog] button, [aria-label='Rename result'] button")].map((b) => b.textContent.trim() + (b.disabled ? " (disabled)" : ""));`);
/** Press Rename and wait until the dialog is gone or says why not. */
export async function apply(app, ed) {
  await ed.press("Rename");
  await sleep(150);
  return app.waitFor("rename finished", async () => {
    const value = await ed.renaming();
    const list = await buttons(app);
    return { done: !list.some((b) => /Renaming|disabled/.test(b)) && !/Renaming…/.test(value) && value !== "", value };
  }, 60_000, 50);
}
export async function revert(app, ed) {
  await ed.press("Revert rename");
  await sleep(150);
  return app.waitFor("revert finished", async () => {
    const value = await ed.renaming();
    return { done: value === "" || (!/Reverting/.test(value) && value.split("\n").length > 1 && !(await buttons(app)).some((b) => /disabled/.test(b))), value };
  }, 60_000, 50);
}
export const tabStrip = (app) => app.wd.execute(`return [...document.querySelectorAll("button, div[draggable], [role=tab]")].filter((e) => /\\.(ts|tsx|js|jsx)\\b/.test(e.textContent) && e.getBoundingClientRect().top < 120 && e.getBoundingClientRect().height < 50).map((e) => e.innerText.replace(/\\s+/g, " ") + (e.querySelector("[class*=rounded-full]") ? " (dot)" : ""));`);
export const save = (app) => app.wd.keys([WebDriver.KEYS.CONTROL, "s"]);
/** Show a file's tab by opening it from File Discovery, then save it. */
export async function saveFile(app, ed, ...segments) {
  await ed.open(...segments);
  await sleep(300); await ed.focus(); await sleep(200); await save(app); await sleep(800);
}
/** An open tab's text as the editor's model has it, visible or not. */
export const shown = (ed) => ed.text();

/** The tab strip: name, whether in front, and the dot's meaning. */
export const tabs = (app) => app.wd.execute(`return [...document.querySelectorAll("[role=tablist][aria-label='Editor tabs'] [role=tab]")].map((e) => e.innerText.replace(/[\\s×]+/g, "") + (e.querySelector("span[title]") ? " [" + e.querySelector("span[title]").title + "]" : "") + (e.getAttribute("aria-selected") === "true" ? " *" : ""));`);
export const clickTab = async (app, name) => { await app.wd.execute(`[...document.querySelectorAll("[role=tablist][aria-label='Editor tabs'] [role=tab]")].find((e) => e.querySelector("span.text-xs").textContent === arguments[0]).click();`, [name]); await sleep(500); };
export const closeTabButton = async (app, name) => { await app.wd.execute(`document.querySelector('button[aria-label="Close ' + arguments[0] + '"]').click();`, [name]); await sleep(600); };
export const dialogs = (app) => app.wd.execute(`return [...document.querySelectorAll("[role=dialog], [role=alertdialog], .fixed.inset-0")].filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.innerText.replace(/\\s+/g, " ").slice(0, 300));`);
export async function saveTab(app, ed, name) { await clickTab(app, name); await ed.focus(); await sleep(200); await save(app); await sleep(700); }
