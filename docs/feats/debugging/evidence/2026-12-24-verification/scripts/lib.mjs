// Shared helpers of the independent verification. Run from a copy of the repository at this folder's place.
import { mkdtemp, mkdir, writeFile, copyFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openSolution, switchToLabel } from "../../../../../../tests/ui/lib/harness.mjs";
import { ownProcesses, sleep } from "../../../../../../tests/ui/lib/editor.mjs";
import { connects, start } from "../../../../../../tests/ui/lib/debugger.mjs";
import { WebDriver } from "../../../../../../tests/ui/lib/webdriver.mjs";
export { openSolution, switchToLabel, ownProcesses, sleep, connects, start, WebDriver };
export const { F5, F9, F10, F11, SHIFT, ENTER, ESCAPE } = WebDriver.KEYS;

export const note = (step, data) => console.log(`# ${step}: ${typeof data === "string" ? data : JSON.stringify(data)}`);
export const flat = (text) => String(text).replace(/\s*\n\s*/g, " | ").slice(0, 500);

/** A disposable project folder with one project file, one solution and one Debug configuration. */
export async function project(files, { language = "typescript", method, command, kind = "debug" }) {
  const root = await mkdtemp(join(tmpdir(), "v-"));
  const all = { ...files,
    "App.craidd": `[project]\nname = "App"\nlanguage = "${language}"\nroot = "."\nkind = "application"\n`,
    "lab.cln": `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["App.craidd"]\n\n[[config]]\nname = "Debug it"\nkind = "${kind}"\ntarget = "App.craidd"\nmethod = "${method}"\ncommand = "${command}"\n` };
  for (const [path, text] of Object.entries(all)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
  return { root, cln: join(root, "lab.cln") };
}

export async function watch(ide, expression, pattern) {
  await ide.app.wd.sendKeys(await ide.app.wd.find("//input[@placeholder='Add expression']"), expression + ENTER);
  return ide.app.waitFor(`watch ${expression} ${pattern}`, async () => { const value = await ide.section("Watch"); return { done: pattern.test(value), value: flat(value) }; }, 6_000, 50);
}

/** Right-click the line number of the open file, as a user does, and save a condition. */
export async function condition(ide, line, text) {
  await ide.front(); await ide.ed.goTo(String(line));
  await ide.app.wd.execute(`const n = [...document.querySelectorAll(".monaco-editor .line-numbers")].find((e) => e.getBoundingClientRect().height > 0 && e.textContent.trim() === arguments[0]);
    const r = n.getBoundingClientRect(), at = { bubbles: true, cancelable: true, view: window, button: 2, buttons: 2, clientX: r.right - 4, clientY: r.top + r.height / 2 };
    const t = document.elementFromPoint(at.clientX, at.clientY);
    t.dispatchEvent(new PointerEvent("pointerdown", { ...at, pointerId: 1, pointerType: "mouse" })); t.dispatchEvent(new MouseEvent("mousedown", at)); t.dispatchEvent(new MouseEvent("contextmenu", at));`, [String(line)]);
  await ide.app.waitFor("condition item", async () => ({ done: await ide.app.wd.execute(`const b = [...document.querySelectorAll("[role=menuitem]")].find((e) => /red condition/.test(e.textContent)); b?.click(); return !!b;`) }), 5_000, 100);
  await ide.app.wd.sendKeys(await ide.app.wd.find("//input[@id='breakpoint-condition']"), text + ENTER);
  await sleep(600);
}

export const click = async (ide, xpath) => ide.app.wd.click(await ide.app.wd.find(xpath));
export const pause = (ide) => click(ide, "//button[contains(@title,'Pause') or contains(@aria-label,'Pause')]");
export const status = (ide, want, ms = 15_000) => ide.app.waitFor(`status ${want}`, async () => { const value = await ide.session(); return { done: want.test(value.status ?? ""), value }; }, ms, 50);

/** Every listening TCP socket on this machine, as "address pid". */
export function listeners() {
  return execFileSync("ss", ["-ltnpH"], { encoding: "utf8" }).split("\n").filter(Boolean)
    .map((line) => ({ address: line.trim().split(/\s+/)[3], pid: Number(/pid=(\d+)/.exec(line)?.[1] ?? 0) }));
}
/** What any process under this test's driver listens on, apart from the driver chain itself. */
export async function ownListeners(ide) {
  const own = new Set(await ownProcesses(ide.app, /./));
  return listeners().filter(({ pid }) => own.has(pid));
}

export async function shot(ide, name) { await copyFile(await ide.app.screenshot(name), join(process.env.SHOTS, `${name}.png`)); }
