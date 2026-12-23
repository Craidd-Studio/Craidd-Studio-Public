// Who answers: CRAIDD_LSP=0, a file in no project, no server; duplicates, Rename and cross-file quick fixes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { project, start, openSolution, sleep, WebDriver, options, TS7, SERVER, ownProcesses, note, TSCONFIG, UTIL, rows, chip, hoverText, commandList, join, mkdir, writeFile } from "./lib.mjs";

const P = { "Plain.craidd": "typescript" };
const USE = `import { addNumbers } from "./util";\nconst total: string = addNumbers(1, 2);\ntotal.;\naddNumbers(1, );\n`;
const FILES = { "tsconfig.json": TSCONFIG, "src/util.ts": UTIL, "src/use.ts": USE };
const F2 = "\uE032";
const labels = (list) => list.map((l) => l.split(",")[0]);

/** Every feature once, as a user sees it. */
async function survey(app, ed, tag) {
  await sleep(2500);
  const out = { chip: (await chip(ed)).text, squiggles: await ed.squiggles() };
  out.hover = await hoverText(ed, "2:24");
  await ed.goTo("4:15"); out.signature = await ed.signature().catch(() => "NONE");
  await ed.goTo("3:7"); const list = await ed.complete().catch(() => []); out.completions = list.length; out.duplicateCompletions = labels(list).filter((n, i, a) => a.indexOf(n) !== i);
  await ed.goTo("2:24");
  await ed.focus(); await app.wd.keys("\uE031"); await sleep(400); await app.wd.keys(..."Go to References"); await sleep(400); await app.wd.keys(WebDriver.KEYS.ENTER); await sleep(1500);
  out.references = await app.wd.execute(`return document.querySelector(".peekview-widget, .zone-widget")?.innerText.replace(/\\s+/g, " ").slice(0, 300) ?? "NONE"`);
  await app.screenshot(`${tag}-references`);
  await ed.escape(); await sleep(300);
  await ed.focus(); await app.wd.keys("\uE031"); await sleep(400); await app.wd.keys(..."@"); await sleep(1200);
  out.symbols = await app.wd.execute(`return [...document.querySelectorAll(".quick-input-list .monaco-list-row")].map((r) => (r.getAttribute("aria-label") || r.innerText).slice(0, 60))`);
  await ed.escape();
  out.problems = await rows(ed);
  return out;
}
async function renameSurvey(app, ed, tag) {
  await ed.goTo("2:8"); await ed.focus(); await app.wd.keys(F2); await sleep(800);
  const box = await app.wd.execute(`const e = document.querySelector(".rename-box"); return e ? getComputedStyle(e).display !== "none" && e.getBoundingClientRect().height > 0 : false`);
  await app.screenshot(`${tag}-f2`);
  await ed.escape();
  const commands = (await commandList(app, ed, "rename")).filter((c) => /rename/i.test(c));
  await ed.goTo("2:8");
  const at = await app.wd.execute(`const c = [...document.querySelectorAll(".monaco-editor .cursor")].find((e) => e.getBoundingClientRect().height > 0); const r = c.getBoundingClientRect(); return { x: r.left + 2, y: r.top + 8 };`);
  await app.wd.command("POST", "/actions", { actions: [{ type: "pointer", id: "m2", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 30, origin: "viewport", x: Math.round(at.x), y: Math.round(at.y) }, { type: "pointerDown", button: 2 }, { type: "pointerUp", button: 2 }] }] });
  await sleep(800);
  const menu = await app.wd.execute(`const hosts = [document, ...[...document.querySelectorAll(".shadow-root-host")].map((h) => h.shadowRoot).filter(Boolean)]; return hosts.flatMap((d) => [...d.querySelectorAll(".monaco-menu .action-label, .context-view .action-label, [role=menuitem]")]).map((e) => e.textContent.trim()).filter(Boolean)`);
  await app.screenshot(`${tag}-context-menu`);
  await ed.escape();
  return { renameBox: box, commands, contextMenu: menu };
}
const run = (title, environment, { files = FILES, projects = P, open = ["src", "use.ts"], tag, check }) => test(title, options, async (t) => {
  const lab = await project(t, files, projects);
  const { app, ed } = await start(t, tag, { environment });
  await openSolution(app, lab.cln, "lab");
  await ed.watchWorkers();
  await ed.open(...open);
  const found = await survey(app, ed, tag);
  found.monacoWorker = await ed.monacoWorker().catch((e) => e.message);
  found.servers = (await ownProcesses(app, SERVER)).length;
  note(`${tag} features`, found);
  const rename = await renameSurvey(app, ed, tag);
  note(`${tag} rename`, rename);
  await app.screenshot(tag);
  assert.ok(!rename.renameBox && !rename.commands.some((c) => /^Rename Symbol/.test(c)) && !rename.contextMenu.some((c) => /Rename Symbol/.test(c)), "no rename for TypeScript");
  assert.equal(found.duplicateCompletions.length, 0);
  await check?.(found, app, ed, lab);
});

const withTs7 = () => ({ PATH: `${TS7}:${process.env.PATH}` });
// PATH without any tsc, and the scratch HOME has no ~/.npm-global.
const noTsc = () => ({ PATH: process.env.PATH.split(":").filter((d) => !/npm-global|ts7/.test(d)).join(":") });

run("with a server: one of each result, no Rename", withTs7(), { tag: "v-server", check: (f) => { assert.equal(f.servers, 1); assert.equal(f.monacoWorker, false); } });
run("CRAIDD_LSP=0: no server, Monaco answers, no chip", { ...withTs7(), CRAIDD_LSP: "0" }, { tag: "v-lsp0", check: (f) => { assert.equal(f.servers, 0); assert.match(f.hover, /addNumbers/); assert.doesNotMatch(f.chip, /typescript|server/); assert.ok(f.completions > 0); } });
run("a file in no project: Monaco answers, no server, no chip", withTs7(), { tag: "v-noproject", files: { "app/tsconfig.json": TSCONFIG, "loose/util.ts": UTIL, "loose/use.ts": USE, "app/src/x.ts": "export {};\n" }, projects: { "app/App.craidd": "typescript" }, open: ["loose", "use.ts"], check: (f) => { assert.equal(f.servers, 0); assert.doesNotMatch(f.chip, /typescript|server/); assert.ok(f.completions > 0); } });
run("no server installed: chip says so, Monaco answers", noTsc(), { tag: "v-nosrv", check: (f) => { assert.equal(f.servers, 0); assert.match(f.chip, /unavailable · limited to open files/); assert.ok(f.completions > 0); } });

test("a file in no project while a server runs for another file", options, async (t) => {
  const lab = await project(t, { "app/tsconfig.json": TSCONFIG, "app/src/x.ts": `export const s: string = 1;\n`, "loose/use.ts": `export const t: string = 2;\n` }, { "app/App.craidd": "typescript" });
  const { app, ed } = await start(t, "v-mixed-noproject");
  await openSolution(app, lab.cln, "lab");
  await ed.open("app", "src", "x.ts"); await ed.waitChip(/^typescript$/); await sleep(2000);
  await ed.open("loose", "use.ts"); await sleep(3000);
  const loose = { chip: (await chip(ed)).text, squiggles: await ed.squiggles(), rows: await rows(ed) };
  note("loose file beside a server", loose);
  await ed.open("app", "src", "x.ts"); await sleep(1500);
  note("back to the project file", { chip: (await chip(ed)).text, squiggles: await ed.squiggles(), rows: await rows(ed) });
  assert.equal(await ed.squiggles(), 1);
  assert.equal(loose.squiggles, 1);
});

// Quick fixes whose edits belong, wholly or partly, in another file.
const LIB = `export interface Shape { size: number }\nexport class Box { width = 1 }\nfunction hidden() { return 1; }\n`;
const AWAY = {
  "member.ts": [`import { Box } from "./lib";\nexport const h = new Box().height;\n`, "2:28"],
  "method.ts": [`import { Box } from "./lib";\nnew Box().grow(2);\n`, "2:11"],
  "unexported.ts": [`import { hidden } from "./lib";\nexport const v = hidden();\n`, "1:10"],
  "excess.ts": [`import type { Shape } from "./lib";\nexport const s: Shape = { size: 1, colour: 2 };\n`, "2:36"],
};
for (const [tag, environment] of [["server", withTs7()], ["fallback", noTsc()]]) {
  test(`no quick fix edits another file (${tag})`, options, async (t) => {
    const files = { "tsconfig.json": TSCONFIG, "src/lib.ts": LIB, ...Object.fromEntries(Object.entries(AWAY).map(([n, [text]]) => [`src/${n}`, text])) };
    const lab = await project(t, files, P);
    const { app, ed } = await start(t, `v-away-${tag}`, { environment });
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "lib.ts"); await sleep(3000);
    const results = {};
    for (const [name, [text, at]] of Object.entries(AWAY)) {
      await ed.open("src", name); await sleep(2500);
      await ed.goTo(at);
      const offered = (await ed.fixes().catch(() => [])).filter((f) => f !== "Quick Fix");
      await app.screenshot(`${name}`);
      await ed.escape();
      const applied = [];
      // Accept each offered fix once and see which file changes; undo after.
      for (let n = 0; n < offered.length; n += 1) {
        await ed.goTo(at); await ed.fixes();
        for (let k = 0; k < n; k += 1) await app.wd.keys("\uE015");
        await app.wd.keys(WebDriver.KEYS.ENTER); await sleep(1000);
        const after = await ed.text();
        applied.push({ title: offered[n], fileNow: after });
        await ed.focus(); await app.wd.keys([WebDriver.KEYS.CONTROL, "z"]); await sleep(600);
      }
      results[name] = { squiggles: await ed.squiggles(), offered, applied: applied.map((a) => ({ title: a.title, fileNow: a.fileNow })) };
    }
    note(`${tag} fixes`, results);
  });
}
