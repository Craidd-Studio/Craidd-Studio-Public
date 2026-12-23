// Shared by the slice 1 verification scripts. Run from a scratch copy of the repository (see ../README.md).
import { mkdtemp, mkdir, rm, writeFile, readFile, readlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { launch, openSolution, switchToLabel } from "../../../../../../../tests/ui/lib/harness.mjs";
import { editorOf, ownProcesses, sleep } from "../../../../../../../tests/ui/lib/editor.mjs";
import { WebDriver } from "../../../../../../../tests/ui/lib/webdriver.mjs";
export { launch, openSolution, switchToLabel, ownProcesses, sleep, WebDriver, join, mkdir, writeFile, readFile, readlink };

export const TS7 = process.env.CRAIDD_TEST_TS7;
export const options = { timeout: 170_000 };
export const SERVER = /tsc --lsp --stdio/;
export const note = (tag, data) => console.log(`# ${tag}: ${typeof data === "string" ? data : JSON.stringify(data)}`);

export async function project(t, files, projects) {
  const root = await mkdtemp(join(tmpdir(), "cui-v-"));
  if (!process.env.KEEP) t.after(() => rm(root, { recursive: true, force: true }));
  const all = { ...files, "lab.cln": `[solution]\nname = "lab"\nversion = "1.0"\nprojects = [${Object.keys(projects).map((p) => `"${p}"`).join(", ")}]\n` };
  for (const [path, language] of Object.entries(projects)) all[path] = `[project]\nname = "${basename(path, ".craidd")}"\nlanguage = "${language}"\nroot = "."\n`;
  for (const [path, text] of Object.entries(all)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
  return { root, cln: join(root, "lab.cln"), write: async (path, text) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }, read: (path) => readFile(join(root, path), "utf8") };
}
export async function start(t, name, { environment = { PATH: `${TS7}:${process.env.PATH}` } } = {}) {
  const app = await launch(name, { environment });
  t.after(() => app.close());
  return { app, ed: editorOf(app) };
}
export const TSCONFIG = `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler", "jsx": "preserve", "allowJs": true, "checkJs": true }, "include": ["src"] }\n`;
export const UTIL = `/** Adds two numbers. */\nexport function addNumbers(first: number, second: number): number {\n  return first + second;\n}\nexport interface Shape { size: number }\n`;

/** Problem rows as one short string, without the tab strip. */
export const rows = async (ed) => (await ed.problems()).replace(/\s*\n\s*/g, " | ");
/** Chip text and hover title. */
export const chip = async (ed) => { const c = await ed.chip(); return { text: c.text, title: c.title }; };
export const commandList = async (app, ed, typed) => {
  await ed.escape(); await ed.focus();
  await app.wd.keys("\uE031"); await sleep(400);
  await app.wd.keys(...typed); await sleep(600);
  const found = await app.wd.execute(`return [...document.querySelectorAll(".quick-input-list .monaco-list-row")].map((r) => r.getAttribute("aria-label") || r.innerText)`);
  await ed.escape();
  return found;
};
export const hoverText = async (ed, at) => { await ed.goTo(at); return ed.hover().catch((e) => `NO HOVER (${e.message.slice(0, 60)})`); };
/** Which program each of this test's server processes is, and its working directory. */
export async function servers(app, pattern = SERVER) {
  const out = [];
  for (const pid of await ownProcesses(app, pattern)) out.push({ pid, exe: await readlink(`/proc/${pid}/exe`).catch(() => "?"), cwd: await readlink(`/proc/${pid}/cwd`).catch(() => "?") });
  return out;
}
