// Second round: try to break the fix for stale documents after hide and show.
import { test } from "node:test";
import assert from "node:assert/strict";
import { project, start, openSolution, switchToLabel, sleep, ownProcesses, options, note, TSCONFIG, rows, chip, SERVER, WebDriver } from "./lib.mjs";

const P = { "Plain.craidd": "typescript" };
const b = (n, extra = "") => `${"// line\n".repeat(n)}export const bad: number = "s";\nexport const label = "x";\n${extra}`;
const A = `import { label } from "./b";\nexport const used: string = label;\n`;
const files = () => ({ "tsconfig.json": TSCONFIG, "src/a.ts": A, "src/b.ts": b(0) });
const at = (text, file) => [...text.matchAll(new RegExp(`${file.replace(".", "\\.")}:(\\d+):`, "g"))].map((m) => Number(m[1]));

async function setup(t, name, lab, { open = "b.ts", bothOpen = false } = {}) {
  const { app, ed } = await start(t, name);
  const A0 = await openSolution(app, lab.cln, "lab");
  await ed.open("src", bothOpen ? open : "a.ts"); await ed.waitChip(/^typescript/); await sleep(1500);
  const before = await ownProcesses(app, SERVER);
  const B = await openSolution(app, lab.cln, "lab");
  await ed.open("src", open);
  const server = async () => (await ownProcesses(app, SERVER)).filter((p) => !before.includes(p));
  return { app, ed, A: A0, B, server };
}
/** Ask until the window registry accepts it; returns how often it refused and why. */
async function visible(w, on) {
  await switchToLabel(w.app, w.A);
  const refused = [];
  for (let n = 0; n < 150; n += 1) {
    try { await w.app.invoke("set_linked_window_visible", { targetLabel: w.B, visible: on }); return refused; }
    catch (error) { refused.push(String(error.message)); await sleep(100); }
  }
  throw new Error(`never accepted: ${refused.at(-1)}`);
}
async function look(w, label, wait = 5000) {
  await switchToLabel(w.app, label);
  await sleep(wait);
  return { chip: (await chip(w.ed)).text, shows: (await w.ed.text()).split("\n").length, squiggles: await w.ed.squiggles(), rows: await rows(w.ed) };
}

test("four hide and show cycles as fast as the app accepts them", options, async (t) => {
  const lab = await project(t, files(), P);
  const w = await setup(t, "r-rapid", lab);
  await w.ed.waitChip(/^typescript/); await sleep(1500);
  const refusals = [];
  for (let n = 1; n <= 4; n += 1) {
    await visible(w, false);
    await lab.write("src/b.ts", b(n));
    refusals.push(...await visible(w, true));
  }
  const found = await look(w, w.B, 9000);
  note("after four cycles", { ...found, refusals: [...new Set(refusals)], servers: (await w.server()).length });
  await w.app.screenshot("rapid");
  assert.deepEqual(at(found.rows, "b.ts"), [5]);
  assert.equal(found.squiggles, 1);
});

test("hide twice, the shown window never touched in between", options, async (t) => {
  const lab = await project(t, files(), P);
  const w = await setup(t, "r-twice", lab);
  await w.ed.waitChip(/^typescript/); await sleep(1500);
  const seen = [];
  for (const n of [2, 4]) {
    await visible(w, false); await sleep(1000); await lab.write("src/b.ts", b(n)); await sleep(1000);
    await visible(w, true); await sleep(5000);
    const found = await look(w, w.B, 1000);
    seen.push({ n, lines: at(found.rows, "b.ts"), shows: found.shows, squiggles: found.squiggles });
  }
  note("twice", seen);
  assert.deepEqual(seen.map((s) => s.lines), [[3], [5]]);
});

test("hidden while its server is still starting", options, async (t) => {
  const lab = await project(t, files(), P);
  const w = await setup(t, "r-starting", lab);
  let pids = [];
  for (let n = 0; n < 200 && !pids.length; n += 1) pids = await w.server();
  for (const pid of pids) process.kill(pid, "SIGSTOP");
  const atStop = await chip(w.ed);
  try {
    await visible(w, false); await sleep(500); await lab.write("src/b.ts", b(3)); await sleep(500);
    await visible(w, true); await sleep(4000);
  } finally { for (const pid of pids) process.kill(pid, "SIGCONT"); }
  const found = await look(w, w.B, 9000);
  note("starting", { pids: pids.length, chipWhenStopped: atStop.text, ...found });
  assert.deepEqual(at(found.rows, "b.ts"), [4]);
  assert.equal(found.squiggles, 1);
});

for (const [tag, padding] of [["small file", 0], ["1 MB file, writer blocked", 12_000]]) {
  test(`hidden and shown twice while its server is stalled (${tag})`, options, async (t) => {
    const extra = Array.from({ length: padding }, (_, i) => `export const pad${i} = "${"x".repeat(60)}";\n`).join("");
    const lab = await project(t, { ...files(), "src/b.ts": b(0, extra) }, P);
    const w = await setup(t, `r-stalled-${padding}`, lab);
    await w.ed.waitChip(/^typescript/); await sleep(4000);
    const pids = await w.server();
    for (const pid of pids) process.kill(pid, "SIGSTOP");
    try {
      await visible(w, false); await sleep(500); await lab.write("src/b.ts", b(2, extra)); await sleep(1000);
      await visible(w, true); await sleep(5000);
      await visible(w, false); await sleep(500); await lab.write("src/b.ts", b(6, extra)); await sleep(1000);
      await visible(w, true); await sleep(5000);
      note("while stalled", await look(w, w.B, 500).then((f) => ({ ...f, rows: f.rows.slice(0, 300) })));
    } finally { for (const pid of pids) process.kill(pid, "SIGCONT"); }
    const found = await look(w, w.B, 12_000);
    note("after the server resumed", { pids: pids.length, ...found });
    await w.app.screenshot("stalled");
    assert.deepEqual(at(found.rows, "b.ts"), [7]);
    assert.equal(found.squiggles, 1);
  });
}

test("both linked windows on one file", options, async (t) => {
  const lab = await project(t, files(), P);
  const w = await setup(t, "r-both", lab, { bothOpen: true });
  await w.ed.waitChip(/^typescript/); await sleep(1500);
  await visible(w, false); await sleep(1000); await lab.write("src/b.ts", b(3)); await sleep(1000);
  const stayed = await look(w, w.A, 3000);
  await visible(w, true); await sleep(5000);
  const shown = await look(w, w.B, 1000), after = await look(w, w.A, 1000);
  note("stayed, while hidden", stayed); note("shown", shown); note("stayed, after", after);
  // The window that stayed keeps the text it had open (7 lines do not appear there), so it reports line 1.
  assert.deepEqual([at(stayed.rows, "b.ts"), at(shown.rows, "b.ts"), at(after.rows, "b.ts")], [[1], [4], [1]]);
  assert.deepEqual([stayed.shows, shown.shows, after.shows], [3, 6, 3]);
});

test("a file in the side view when the window is hidden", options, async (t) => {
  const lab = await project(t, files(), P);
  const w = await setup(t, "r-split", lab, { open: "a.ts" });
  await w.ed.waitChip(/^typescript/); await sleep(1000);
  const beside = async () => {
    // A restored window lists its folders closed: unfold `src` in File Discovery.
    await w.app.wd.execute(`const leaf = (name) => [...document.querySelectorAll("span")].filter((e) => e.childElementCount === 0 && e.textContent.trim() === name && e.getBoundingClientRect().left < 300);
      const head = [...document.querySelectorAll("span, div")].find((e) => e.childElementCount === 0 && /^file discovery$/i.test(e.textContent.trim()));
      const below = (e) => e.getBoundingClientRect().top > head.getBoundingClientRect().top;
      if (!leaf("b.ts").some(below)) leaf("src").find(below).click();`);
    await sleep(1500);
    await w.app.wd.execute(`const row = [...document.querySelectorAll("span")].filter((e) => e.childElementCount === 0 && e.textContent.trim() === "b.ts" && e.getBoundingClientRect().left < 300).at(-1);
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 120, clientY: 200 }));`);
    await sleep(500);
    await w.app.wd.execute(`[...document.querySelectorAll("button")].find((e) => e.textContent.trim() === "Open in Side Window").click();`);
    await sleep(2500);
  };
  const editors = () => w.app.wd.execute(`return [...document.querySelectorAll(".monaco-editor[data-uri]")].filter((e) => e.getBoundingClientRect().width > 0).map((e) => ({ file: e.dataset.uri.split("/").pop(), first: [...e.querySelectorAll(".view-line")].sort((x, y) => parseFloat(x.style.top) - parseFloat(y.style.top))[0]?.textContent.replaceAll("\\u00a0", " "), lines: e.querySelectorAll(".view-line").length, errors: e.querySelectorAll(".squiggly-error").length }));`);
  await beside();
  note("side view before hiding", { editors: await editors(), rows: await rows(w.ed) });
  if (process.env.CONTROL) {
    await lab.write("src/b.ts", b(3, "export const more: number = \"t\";\n"));
    await w.ed.focus();
    await w.app.wd.execute(`[...document.querySelectorAll("button, span")].find((e) => e.textContent.trim() === "×")?.click();`);
    await switchToLabel(w.app, w.B); await sleep(5000);
    note("control, never hidden", { editors: await editors(), rows: await rows(w.ed), chip: (await chip(w.ed)).text });
    return;
  }
  await visible(w, false); await sleep(1000); await lab.write("src/b.ts", b(3, "export const more: number = \"t\";\n")); await sleep(1000);
  await visible(w, true); await sleep(5000);
  await switchToLabel(w.app, w.B); await sleep(1000);
  const restored = await editors();
  note("restored", { editors: restored, rows: await rows(w.ed) });
  await beside();
  const again = { editors: await editors(), rows: await rows(w.ed) };
  note("opened beside again", again);
  await w.app.screenshot("split");
  // Problems does not list a file that is only in the side view, hidden or not (see the CONTROL run),
  // so this checks what the side view draws.
  const side = again.editors.at(-1);
  assert.deepEqual([side.file, side.lines, side.errors], ["b.ts", 7, 2]);
});

test("hidden straight after typing and saving", options, async (t) => {
  const lab = await project(t, files(), P);
  const w = await setup(t, "r-type", lab);
  await w.ed.waitChip(/^typescript/); await sleep(1500);
  await w.ed.goTo("1:1");
  await w.ed.type("// typed\n");
  await w.app.wd.keys([WebDriver.KEYS.CONTROL, "s"]);
  // The window hides itself at once. It is destroyed on success, so nothing waits for the reply.
  const refused = [];
  const typed = Date.now();
  for (let n = 0; n < 150; n += 1) {
    try {
      await w.app.wd.execute(`const label = arguments[0]; window.__hide = null; setTimeout(() => window.__TAURI_INTERNALS__.invoke("set_linked_window_visible", { targetLabel: label, visible: false }).catch((e) => { window.__hide = String(e); }), 0);`, [w.B]);
      await sleep(60);
      const why = await w.app.wd.execute("return window.__hide;");
      if (why) refused.push(why);
    } catch (error) { note("hide ended with", String(error.message).slice(0, 200)); break; }
  }
  note("hide refused while", { why: [...new Set(refused)], times: refused.length, ms: Date.now() - typed, onDisk: (await lab.read("src/b.ts")).split("\n")[0] });
  await sleep(1500);
  await switchToLabel(w.app, w.A);
  note("windows left", (await w.app.wd.windowHandles()).length);
  const saved = await lab.read("src/b.ts");
  await lab.write("src/b.ts", `// on disk\n// on disk\n${saved}`); await sleep(1000);
  await visible(w, true); await sleep(5000);
  const found = await look(w, w.B, 1000);
  note("typed, saved, hidden", { saved: saved.split("\n"), ...found });
  assert.deepEqual(at(found.rows, "b.ts"), [4]);
  assert.equal(found.squiggles, 1);
});
