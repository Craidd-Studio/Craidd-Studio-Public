// Reaching things by keyboard, and on a short screen (CJB 78fcd3a9). Nothing here is clicked that the keyboard should reach.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, openSolution } from "./lib/harness.mjs";
import { editorOf, sleep } from "./lib/editor.mjs";
import { WebDriver } from "./lib/webdriver.mjs";

const { ENTER, SHIFT } = WebDriver.KEYS;
const TAB = "\uE004", LEFT = "\uE012", UP = "\uE013", RIGHT = "\uE014", DOWN = "\uE015", PAGE_DOWN = "\uE00F";

async function begin(t, scenario) {
  const root = await mkdtemp(join(tmpdir(), "cui-keys-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src/deep"), { recursive: true });
  for (const name of ["src/main.cpp", "src/deep/inner.cpp"]) await writeFile(join(root, name), `// ${name}\n`);
  await writeFile(join(root, "lab.cln"), `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`);
  await writeFile(join(root, "Lab.craidd"), `[project]\nname = "Lab"\nlanguage = "cpp"\nroot = "."\n`);
  const app = await launch(scenario);
  t.after(() => app.close());
  await openSolution(app, join(root, "lab.cln"), "lab");
  await sleep(800);
  const { wd } = app;
  const focused = () => wd.execute(`const e = document.activeElement; return { text: (e.innerText || e.getAttribute("aria-label") || e.tagName).split("\\n")[0].trim(), tree: e.closest("[role=tree]")?.getAttribute("aria-label") ?? "", expanded: e.getAttribute("aria-expanded"), panel: !!e.closest(".pw-details"), outline: getComputedStyle(e).outlineStyle };`);
  return { app, wd, ed: editorOf(app), focused,
    /** Tab until `there`, as a keyboard user has to. */
    async tabTo(what, there, most = 60, key = TAB) {
      const seen = [];
      for (let i = 0; i < most; i += 1) { await wd.keys(key); const at = await focused(); seen.push(at.text); if (there(at)) return at; }
      assert.fail(`Tab never reached ${what}: ${JSON.stringify(seen)}`);
    },
    /** Press `key` until the focused row is `name`. */
    async moveTo(name, key = DOWN, most = 15) {
      for (let i = 0; i < most; i += 1) { if ((await focused()).text === name) return; await wd.keys(key); await sleep(60); }
      assert.fail(`${name} was not reached; on ${JSON.stringify(await focused())}`);
    },
    click: (label) => wd.execute(`const b = [...document.querySelectorAll("button, [role=menuitem]")].find((b) => b.textContent.trim().startsWith(arguments[0]) && b.getBoundingClientRect().width > 0); if (!b) throw Error("no " + arguments[0]); b.click();`, [label]),
    size: async (width, height) => { await wd.command("POST", "/window/rect", { width, height }); await sleep(500); } };
}

test("a file is opened from both trees with the keyboard alone, and Tab leaves them again", async (t) => {
  const w = await begin(t, "keyboard-tree");
  const first = await w.tabTo("File Discovery", (at) => at.tree === "File Discovery");
  assert.equal(first.outline, "solid", "the row with focus is marked");
  await w.moveTo("src"); assert.equal((await w.focused()).expanded, "false");
  await w.wd.keys(RIGHT); await sleep(500);
  assert.deepEqual([(await w.focused()).text, (await w.focused()).expanded], ["src", "true"], "Right unfolds");
  await w.wd.keys(RIGHT); await w.moveTo("deep"); await w.wd.keys(ENTER); await sleep(500);
  await w.moveTo("inner.cpp"); await w.wd.keys(ENTER);
  await w.app.waitFor("inner.cpp in the editor", async () => ({ done: Boolean((await w.ed.uri())?.endsWith("/src/deep/inner.cpp")) }), 10_000, 50);
  await sleep(500);
  assert.equal((await w.focused()).text, "inner.cpp", "focus stays in the tree");
  await w.wd.keys(LEFT); assert.equal((await w.focused()).text, "deep", "Left goes to the parent");
  await w.wd.keys(LEFT); await sleep(100); assert.equal((await w.focused()).expanded, "false", "and folds it");

  await w.wd.keys([SHIFT, TAB]); await sleep(100);
  assert.notEqual((await w.focused()).tree, "File Discovery", "Shift+Tab leaves");
  await w.wd.keys(TAB); await sleep(100);
  assert.equal((await w.focused()).tree, "File Discovery", "and Tab comes back");
  await w.wd.keys(TAB); await sleep(100);
  assert.notEqual((await w.focused()).tree, "File Discovery", "Tab leaves");
  // Backwards: forwards leads into the code editor, where Tab types a tab.
  await w.tabTo("Solution Explorer", (at) => at.tree === "Solution Explorer", 10, [SHIFT, TAB]);
  await w.moveTo("src"); if ((await w.focused()).expanded === "false") await w.wd.keys(RIGHT); await sleep(300);
  await w.moveTo("main.cpp"); await w.wd.keys(" ");
  await w.app.waitFor("main.cpp in the editor", async () => ({ done: Boolean((await w.ed.uri())?.endsWith("/src/main.cpp")) }), 10_000, 50);
  await w.wd.keys(UP); assert.notEqual((await w.focused()).text, "main.cpp");
});

test("the wizard's template details are a Tab stop, and the keyboard scrolls them", async (t) => {
  const w = await begin(t, "keyboard-wizard");
  await w.size(1280, 696);
  await w.click("Project"); await sleep(300); await w.click("Add → New Blank Project…"); await sleep(1000);
  await w.tabTo("the details with Tools for building", (at) => at.panel);
  const panel = () => w.wd.execute(`const e = document.querySelector(".pw-details"); return { top: e.scrollTop, more: e.scrollHeight - e.clientHeight };`);
  const before = await panel();
  assert.ok(before.more > 0, `there is something to scroll: ${JSON.stringify(before)}`);
  await w.wd.keys(PAGE_DOWN); await sleep(600);
  assert.ok((await panel()).top > before.top, "Page Down scrolls it");
  await w.tabTo("a button after it", (at) => !at.panel, 3);
});

test("Start capture is in view on a 1280x696 screen after Review capture", async (t) => {
  const w = await begin(t, "short-screen-capture");
  const busy = spawn("python3", ["-c", "while True: pass"]);
  t.after(() => busy.kill());
  await w.size(1280, 696);
  await w.click("Run"); await sleep(300); await w.click("Attach to Process…");
  await w.app.waitFor("process list", async () => ({ done: await w.wd.execute(`return !!document.querySelector('[aria-label="Search processes"]');`) }), 10_000);
  await w.wd.execute(`const i = document.querySelector('[aria-label="Search processes"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, arguments[0]); i.dispatchEvent(new Event("input", { bubbles: true }));`, [String(busy.pid)]);
  await w.app.waitFor("the process", async () => ({ done: await w.wd.execute(`const e = [...document.querySelectorAll('[aria-label="Running processes"] :is(button, [role=option], li, tr)')].find((e) => e.innerText.includes(arguments[0])); e?.click(); return !!e;`, [String(busy.pid)]) }), 10_000);
  await sleep(300); await w.click("Profile only"); await sleep(2000);
  await w.click("CPU sampling"); await sleep(600); await w.click("Open in Editor Panel"); await sleep(1000);
  const area = () => w.wd.execute(`const s = [...document.querySelectorAll(".perf-setup")].find((e) => e.clientHeight); const r = s?.getBoundingClientRect(), b = s && [...s.querySelectorAll("button")].find((b) => b.innerText.trim() === "Start capture"), q = b?.getBoundingClientRect();
    return { area: s && { height: s.clientHeight, scroll: s.scrollHeight }, start: q ? { top: q.top - r.top, bottom: r.bottom - q.bottom } : null, on: q ? document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2) === b : false };`);
  await w.app.waitFor("Review capture", async () => ({ done: await w.wd.execute(`const b = [...document.querySelectorAll(".perf-setup button")].find((b) => b.innerText.trim() === "Review capture" && !b.disabled); b?.click(); return !!b;`) }), 10_000);
  await w.app.waitFor("the reviewed plan", async () => ({ done: Boolean((await area()).start) }), 10_000);
  await sleep(400);
  const seen = await area();
  await w.app.screenshot("reviewed");
  assert.ok(seen.on && seen.start.top >= 0 && seen.start.bottom >= 0, `Start capture can be seen and clicked: ${JSON.stringify(seen)}`);
});
