// Edits by another program while the Craidd window keeps focus (CJB 59642eb4): no focus event may be needed to see them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, openSolution } from "./lib/harness.mjs";
import { editorOf, sleep } from "./lib/editor.mjs";
import { WebDriver } from "./lib/webdriver.mjs";

const { CONTROL } = WebDriver.KEYS;
const LINES = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`);
const text = (lines, eol = "\n") => lines.join(eol) + eol;

async function begin(t, scenario) {
  const root = await mkdtemp(join(tmpdir(), "cui-outside-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["one.txt", "two.txt"]) await writeFile(join(root, name), text(LINES));
  await writeFile(join(root, "lab.cln"), `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`);
  await writeFile(join(root, "Lab.craidd"), `[project]\nname = "Lab"\nlanguage = "cpp"\nroot = "."\n`);
  const app = await launch(scenario);
  t.after(() => app.close());
  await openSolution(app, join(root, "lab.cln"), "lab");
  const ed = editorOf(app);
  const { wd } = app;
  await ed.open("two.txt");
  await ed.open("one.txt");
  await wd.execute(`window.__focused = 0; window.addEventListener("focus", () => { window.__focused += 1; });`);
  /** What the dot on a file's tab means, as its tooltip says it. */
  const dot = (name) => wd.execute(`return [...document.querySelectorAll("[role=tab]")].find((t) => t.title.endsWith("/" + arguments[0]))?.querySelector("span[title]")?.title ?? "";`, [name]);
  return { app, ed, wd, path: (name) => join(root, name),
    disk: (name) => readFile(join(root, name), "utf8"),
    /** The line numbers in view, top first. */
    topLine: () => wd.execute(`const e = [...document.querySelectorAll(".monaco-editor")].find((e) => e.getBoundingClientRect().width > 0), top = e.getBoundingClientRect().top;
      return Math.min(...[...e.querySelectorAll(".line-numbers")].filter((n) => n.getBoundingClientRect().top >= top - 1).map((n) => Number(n.textContent)));`),
    /** The text beside a line number in view. */
    lineAt: (number) => wd.execute(`const e = [...document.querySelectorAll(".monaco-editor")].find((e) => e.getBoundingClientRect().width > 0);
      const y = [...e.querySelectorAll(".line-numbers")].find((n) => n.textContent === String(arguments[0]))?.getBoundingClientRect().top;
      return [...e.querySelectorAll(".view-line")].find((l) => Math.abs(l.getBoundingClientRect().top - y) < 2)?.textContent.replaceAll("\u00a0", " ");`, [number]),
    shows: (what, wanted = true) => app.waitFor(`${what} ${wanted ? "shown" : "gone"}`, async () => { const value = await ed.text(); return { done: value.replaceAll("\u00a0", " ").includes(what) === wanted, value }; }, 8_000, 100),
    dot,
    waitDot: (name, wanted) => app.waitFor(`${name} marked "${wanted}"`, async () => { const value = await dot(name); return { done: value === wanted, value }; }, 8_000, 100),
    save: async () => { await wd.keys([CONTROL, "s"]); await sleep(500); },
    stayedFocused: async () => assert.equal(await wd.execute("return window.__focused;"), 0, "the window got no focus event") };
}

test("an outside edit to a clean tab shows while the window keeps focus, and the cursor and scroll position stay", async (t) => {
  const w = await begin(t, "outside-clean");
  await w.ed.goTo("120:4");
  const top = await w.topLine();
  assert.ok(top > 80, `scrolled down to ${top}`);

  // Lines above and below the cursor change; its own stays.
  const lines = [...LINES]; lines[0] = "changed first"; lines[121] = "changed below";
  await writeFile(w.path("one.txt"), text(lines));
  await writeFile(w.path("two.txt"), text(["changed two", ...LINES]));
  await w.shows("changed below");
  assert.equal(await w.topLine(), top, "the scroll position");
  assert.equal(await w.dot("one.txt"), "", "still a clean tab");
  await w.ed.type("#"); await w.save();
  lines[119] = "lin#e 120";
  assert.equal(await w.disk("one.txt"), text(lines), "typing goes on at the same place, on top of the outside edit");

  // One added line above: the cursor stays with its own text.
  await writeFile(w.path("one.txt"), text(["added", ...lines]));
  await w.app.waitFor("the added line", async () => { const value = await w.lineAt(121); return { done: value === "lin#e 120", value }; }, 8_000, 100);
  assert.equal(await w.topLine(), top, "the scroll position, with a line added above");
  await w.ed.type("#"); await w.save();
  lines[119] = "lin##e 120";
  assert.equal(await w.disk("one.txt"), text(["added", ...lines]));

  // Other line endings alone leave the tab clean and are kept by the next save.
  await writeFile(w.path("one.txt"), text(["added", ...lines], "\r\n"));
  await sleep(5_000);
  assert.equal(await w.dot("one.txt"), "");
  await w.ed.type("#"); await w.save();
  lines[119] = "lin###e 120";
  assert.equal(await w.disk("one.txt"), text(["added", ...lines], "\r\n"));

  await w.wd.execute(`[...document.querySelectorAll("[role=tab]")].find((t) => t.title.endsWith("/two.txt")).click();`);
  await w.ed.goTo(1);
  await w.shows("changed two");
  await w.stayedFocused();
});

test("an outside edit never replaces unsaved edits, and a deleted or emptied file never empties its tab", async (t) => {
  const w = await begin(t, "outside-kept");
  await w.ed.goTo("3:1"); await w.ed.type("mine ");
  await writeFile(w.path("one.txt"), "theirs\n");
  await writeFile(w.path("two.txt"), "");
  await w.waitDot("one.txt", "Changed on disk");
  await w.waitDot("two.txt", "Changed on disk");
  await w.shows("mine line 3");
  assert.equal(await w.disk("one.txt"), "theirs\n");
  await rm(w.path("two.txt"));
  await w.waitDot("two.txt", "Deleted on disk");
  await w.wd.execute(`[...document.querySelectorAll("[role=tab]")].find((t) => t.title.endsWith("/two.txt")).click();`);
  await w.shows("line 5");
  await writeFile(w.path("two.txt"), "back again\n");
  await w.shows("back again");
  await w.waitDot("two.txt", "");
  await w.stayedFocused();
});
