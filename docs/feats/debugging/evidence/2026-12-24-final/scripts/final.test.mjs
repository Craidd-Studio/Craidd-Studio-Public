// Last recheck: two paused windows, and breakpoints changed quickly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { note, flat, shot, sleep, F5, F9 } from "./lib.mjs";
import { only, at, TALLY, MAIN, setup, parts, toggle, snap, choose, windowThreads, running, stop, selected } from "./tauri-lib.mjs";

const N = Number(process.env.N ?? 24);
const count = async (ide) => Number(await ide.app.wd.execute("return document.body.innerText.match(/breakpoints\\s*·\\s*(\\d+)/i)?.[1] ?? -1;"));
const focus = (ide) => ide.app.wd.execute("const a = document.activeElement; return { window: document.hasFocus(), element: a?.tagName + ' ' + String(a?.className ?? '').slice(0, 60) };");
const full = async (ide) => ({ at: await snap(ide), windows: (await windowThreads(ide)).map((w) => w.replace(/, ID \d+,/, ",").replace(/ ran for [^,]+/, "")), breakpoints: await count(ide), thread: await selected(ide), focus: await focus(ide) });
const isPaused = (list, name) => list.some((w) => w.startsWith(`Tauri window: ${name},`) && /, paused/.test(w));
async function until(check, ms) {
  const end = Date.now() + ms;
  for (;;) { if (await check()) return true; if (Date.now() > end) return false; await sleep(250); }
}

async function twoWindows(t, name) {
  const ide = await setup(t, { windows: "two", name, environment: process.env.DAP_WRAP ? { PATH: `${process.env.DAP_WRAP}:${process.env.PATH}` } : undefined });
  await ide.ed.open(...parts(MAIN));
  await ide.key(F5); await running(ide);
  await ide.app.waitFor("two named", async () => { const v = await windowThreads(ide); return { done: v.length === 2 && v.every((x) => /: /.test(x)), value: v }; }, 30_000, 1000);
  return ide;
}

/** Both windows stopped on the loop, and the breakpoint gone again. */
async function bothPaused(ide) {
  await toggle(ide, TALLY, 4);
  assert.ok(await until(async () => { const v = await windowThreads(ide); return isPaused(v, "main") && isPaused(v, "side"); }, 20_000), "both windows paused");
  await toggle(ide, TALLY, 4);
  assert.ok(await until(async () => (await count(ide)) === 0, 5000), "the breakpoint is off");
  await sleep(500);
  return /window: (\w+)/.exec(await selected(ide))?.[1] ?? "none";
}

/** The other window must be shown as paused, and one Continue must move it. */
async function otherGoesOn(ide, viewed, other, round) {
  const paused = () => windowThreads(ide).then((v) => isPaused(v, other));
  const shown = await until(async () => (await snap(ide)).startsWith("paused") && (await selected(ide)).includes(`window: ${other}`) && (await paused()), 8000);
  const stack = flat(await ide.section("Call stack"));
  const result = { shown: shown && /tally/.test(stack), moved: false };
  if (!result.shown) { note(`${round}: NOT SHOWN`, { ...await full(ide), stack }); await shot(ide, `final-not-shown-${round.replaceAll(" ", "-")}`); }
  await ide.key(F5);
  result.moved = await until(async () => (await snap(ide)).startsWith("running") && !(await paused()), 15_000);
  if (!result.moved) { // Recorded before anything else is done.
    note(`${round}: LEFT PAUSED 15 s AFTER CONTINUE`, { ...await full(ide), stack: flat(await ide.section("Call stack")), output: (await ide.output()).slice(-500) });
    await shot(ide, `final-left-paused-${round.replaceAll(" ", "-")}`);
    await ide.key(F5); await sleep(5000);
    note(`${round}: after another F5`, await full(ide));
  }
  return result;
}

const tally = (results) => ({ counted: results.length, shown: results.filter((r) => r.shown).length, moved: results.filter((r) => r.moved).length,
  otherStoppedLast: results.filter((r) => r.last === r.other).length, viewedMain: results.filter((r) => r.viewed === "main").length });

for (const action of ["reload", "continue"]) {
  test(`two: the viewed window ${action}s, ${N} rounds`, only(`two ${action}`), async (t) => {
    const ide = await twoWindows(t, `two-${action}`);
    const results = [];
    for (let n = 1; n <= N; n++) {
      const viewed = action === "reload" || n % 2 ? "main" : "side", other = viewed === "main" ? "side" : "main";
      const last = await bothPaused(ide);
      await choose(ide, `^Tauri window: ${viewed}`);
      assert.match(await selected(ide), new RegExp(`window: ${viewed}`));
      if (action === "reload") await writeFile(at("src-tauri/reload"), "");
      else await ide.key(F5);
      // Craidd has to hear of the action before the other window's state means anything.
      if (!(await until(async () => !isPaused(await windowThreads(ide), viewed), 10_000))) {
        const flag = await import("node:fs").then((fs) => fs.existsSync(at("src-tauri/reload")));
        note(`${action} ${n}: VIEWED STILL SHOWN PAUSED after 10 s`, { viewed, last, flagStillThere: flag, ...await full(ide), stack: flat(await ide.section("Call stack")), output: (await ide.output()).slice(-500) });
        await shot(ide, `final-viewed-stays-${action}-${n}`);
        await sleep(20_000); note(`${action} ${n}: 20 s later`, await full(ide));
        await ide.key(F5); await sleep(5000); note(`${action} ${n}: after F5`, await full(ide));
        results.push({ viewed, other, last, shown: false, moved: false, stuckViewed: true });
        break;
      }
      const result = { viewed, other, last, ...await otherGoesOn(ide, viewed, other, `${action} ${n}`) };
      results.push(result);
      note(`${action} ${n}`, result);
      if (!result.moved) break;
      await sleep(action === "reload" ? 2500 : 500);
    }
    note(`${action} TOTAL`, tally(results));
    const p = (await ide.programs())[0];
    await stop(ide, p.ports, "Stop");
  });
}

const closes = [];
for (let n = 1; n <= N; n++) {
  test(`two: the viewed window closes, round ${n}`, only(`two close`), async (t) => {
    const ide = await twoWindows(t, `two-close-${n}`);
    let last = await bothPaused(ide);
    if (process.env.MAIN_LAST) { // main goes once with the breakpoint on, so that it is the one that stopped last.
      await choose(ide, "^Tauri window: main");
      await toggle(ide, TALLY, 4);
      await ide.key(F5); await sleep(2500);
      await toggle(ide, TALLY, 4);
      assert.ok(await until(async () => { const v = await windowThreads(ide); return isPaused(v, "main") && isPaused(v, "side"); }, 10_000), "both paused again");
      assert.ok(await until(async () => (await count(ide)) === 0, 5000), "the breakpoint is off");
      last = "main";
    }
    await choose(ide, "^Tauri window: side");
    assert.match(await selected(ide), /window: side/);
    await writeFile(at("src-tauri/close-side"), "");
    assert.ok(await until(async () => (await windowThreads(ide)).length === 1, 10_000), "side closed");
    const result = { viewed: "side", other: "main", last, ...await otherGoesOn(ide, "side", "main", `close ${n}`) };
    closes.push(result);
    note(`close ${n}`, result);
    note("close TOTAL so far", tally(closes));
    const p = (await ide.programs())[0];
    await stop(ide, p.ports, "Stop");
  });
}

// ── Breakpoints changed quickly ──
const LINES = { "tally.ts:4": [TALLY, 4], "tally.ts:6": [TALLY, 6], "main.tsx:9": [MAIN, 9], "main.tsx:5": [MAIN, 5] };
let seed = Number(process.env.SEED ?? 7);
const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
/** Craidd's own breakpoint list, by the label on each entry's remove button. */
const listed = async (ide) => (await ide.app.wd.execute("return [...document.querySelectorAll(\"button[aria-label^='Remove breakpoint at ']\")].map((b) => / at (.*) for /.exec(b.getAttribute('aria-label'))?.[1]?.split('/').pop());")).sort();

/** The breakpoint gutter beside a line of the open file, in viewport coordinates. */
const gutter = (ide, line) => ide.app.wd.execute("for (const n of document.querySelectorAll('.monaco-editor .line-numbers')) { if (n.textContent.trim() !== String(arguments[0])) continue; const r = n.getBoundingClientRect(), m = n.closest('.monaco-editor').querySelector('.glyph-margin')?.getBoundingClientRect(); if (r.height) return { x: (m ? m.left : r.left - 20) + 8, y: r.top + r.height / 2 }; } return null;", [line]);

/** The gutter clicked several times on one line, with next to no pause. Nothing is typed, so the file cannot change. */
async function hammer(ide, line, times) {
  const [file, number] = LINES[line];
  await ide.front(); await ide.ed.open(...parts(file));
  for (let i = 0; i < times; i++) {
    const where = await gutter(ide, number);
    assert.ok(where, `line ${number} of ${file} is on screen`);
    await ide.app.wd.pointerAt(where.x, where.y, true); await sleep(random(4) * 25);
  }
}

/** Nothing this test did may have changed the page's sources. */
const sources = async () => (await Promise.all([MAIN, TALLY].map((f) => readFile(at(f), "utf8")))).join("\n");

/** Where the program stops over the next beats. */
async function stops(ide, wanted) {
  const seen = [];
  for (let i = 0; i < 14; i++) {
    if (!(await until(async () => (await snap(ide)).startsWith("paused"), wanted.length ? 6000 : 4000))) break;
    seen.push((await ide.session()).where);
    await ide.key(F5); await sleep(300);
  }
  return seen;
}

test("churn: breakpoints added and removed while the window starts, loads and reloads", { ...only("churn"), timeout: 900_000 }, async (t) => {
  const ide = await setup(t, { name: "churn" });
  await ide.ed.open(...parts(MAIN));
  const original = await sources();
  const set = new Set();
  const flip = async (line, times) => { await hammer(ide, line, times); if (times % 2) set.has(line) ? set.delete(line) : set.add(line); };
  const rounds = Number(process.env.ROUNDS ?? 24), results = [];
  for (let n = 1; n <= rounds; n++) {
    const when = n === 1 || n % 8 === 0 ? "start" : n % 2 ? "before reload" : "during reload";
    if (when === "start") {
      if ((await ide.session()).status !== "terminated" && n > 1) { await stop(ide, (await ide.programs())[0].ports, `Stop before ${n}`); }
      await ide.key(F5); await sleep(random(8) * 400);
    } else if (when === "during reload") { await writeFile(at("src-tauri/reload"), ""); await sleep(random(8) * 100); }
    const changes = [];
    for (let k = 0; k < 2 + random(3); k++) { const line = Object.keys(LINES)[random(4)], times = 1 + random(6); changes.push(`${line}x${times}`); await flip(line, times); }
    if (when === "before reload") await writeFile(at("src-tauri/reload"), "");
    if (n === 1 || when === "start") await running(ide).catch(() => {});
    await sleep(3000);
    assert.equal(await sources(), original, "the sources are unchanged");
    const expected = await listed(ide), model = [...set].sort();
    set.clear(); for (const l of expected) set.add(l);
    const state = await snap(ide), windows = (await windowThreads(ide)).length;
    // Stops left from before the last change are let go first.
    for (let i = 0; i < 3 && (await snap(ide)).startsWith("paused"); i++) { await ide.key(F5); await sleep(400); }
    const beats = await stops(ide, expected);
    const extra = [...new Set(beats)].filter((w) => !expected.includes(w));
    const missed = expected.filter((l) => l in LINES && l !== "main.tsx:5" && !beats.includes(l)); 
    // The line that runs only as the page loads: one more reload, with everything settled.
    for (const l of expected) if (l !== "main.tsx:5") await ide.app.wd.execute("[...document.querySelectorAll(\"button[aria-label^='Remove breakpoint at ']\")].find((b) => b.getAttribute('aria-label').includes('/' + arguments[0] + ' for '))?.click();", [l]);
    await sleep(500);
    for (let i = 0; i < 3 && (await snap(ide)).startsWith("paused"); i++) { await ide.key(F5); await sleep(400); }
    const kept = await listed(ide);
    set.clear(); for (const l of kept) set.add(l);
    await writeFile(at("src-tauri/reload"), "");
    const load = await until(async () => (await snap(ide)).startsWith("paused"), 6000) ? (await ide.session()).where : null;
    const loadOk = kept.includes("main.tsx:5") ? load === "main.tsx:5" : load === null;
    const result = { n, when, changes: changes.join(" "), listed: expected, pressModelAgrees: JSON.stringify(expected) === JSON.stringify(model), state, windows, stops: beats.length, stoppedOnRemoved: extra, missed, kept, onReload: load, onReloadOk: loadOk };
    results.push(result);
    note(`churn ${n}`, result);
    if (extra.length || missed.length || !loadOk) { note(`churn ${n} detail`, { at: await snap(ide), listed: await listed(ide), beats, output: (await ide.output()).slice(-700) }); await shot(ide, `final-churn-${n}`); }
    if (process.env.PROBE && (missed.length || !loadOk) && (await snap(ide)).startsWith("running")) {
      const windowsNow = await windowThreads(ide), flagLeft = (await import("node:fs")).existsSync(at("src-tauri/reload"));
      const chose = await choose(ide, "^Tauri window.*pause this window"); await sleep(4000);
      note(`churn ${n} probe`, { flagLeft, windows: windowsNow, chose, afterPause: await snap(ide), stack: flat(await ide.section("Call stack")), said: (await ide.output()).split("\n").filter((l) => /window|Window|tally|main\.tsx|rror/.test(l)).slice(-8) });
      await shot(ide, `final-churn-probe-${n}`);
      break;
    }
    if (load) { await ide.key(F5); await sleep(500); }
  }
  note("churn TOTAL", { rounds: results.length, removedStillStopped: results.filter((r) => r.stoppedOnRemoved.length).length, setMissed: results.filter((r) => r.missed.length).length, reloadWrong: results.filter((r) => !r.onReloadOk).length, pressModelDiffers: results.filter((r) => !r.pressModelAgrees).length });
  note("output", (await ide.output()).split("\n").filter((l) => /tally|main\.tsx|Window debugger/.test(l)).slice(-10));
});

// ── Breakpoints changed while a session starts ──
const atStartRounds = Number(process.env.ROUNDS ?? 16);
test("atstart: a breakpoint changed while the session starts still works", { ...only("atstart"), timeout: 900_000 }, async (t) => {
  const ide = await setup(t, { name: "atstart" });
  await ide.ed.open(...parts(MAIN));
  const results = [];
  for (let n = 1; n <= atStartRounds; n++) {
    await ide.front(); await ide.ed.open(...parts(TALLY)); await ide.ed.goTo("4");
    const delay = random(12) * 250, times = 1 + 2 * random(3); // odd: the breakpoint ends up set
    await ide.key(F5); await sleep(delay);
    const stateAtChange = (await ide.session()).status, began = (await ide.output()).slice(-200).includes("only this computer");
    for (let i = 0; i < times; i++) { await ide.app.wd.keys(F9); await sleep(random(4) * 25); }
    await until(async () => /paused|running/.test(await snap(ide)), 60_000);
    const list = await listed(ide);
    const stopped = await until(async () => (await snap(ide)).startsWith("paused"), list.length ? 12_000 : 1000);
    const result = { n, delay, times, stateAtChange, portSaidAtChange: began, listed: list, stopped: stopped ? (await ide.session()).where : null };
    if (list.length && !stopped) {
      // Does anything bring it back: the same breakpoint set again, another line, a reload?
      await toggle(ide, TALLY, 4); await toggle(ide, TALLY, 4);
      result.afterSettingAgain = await until(async () => (await snap(ide)).startsWith("paused"), 5000);
      await toggle(ide, TALLY, 6);
      result.afterAnotherLine = await until(async () => (await snap(ide)).startsWith("paused"), 5000);
      await writeFile(at("src-tauri/reload"), "");
      result.afterReload = await until(async () => (await snap(ide)).startsWith("paused"), 8000);
      result.listedThen = await listed(ide); result.windows = await windowThreads(ide); result.output = (await ide.output()).split("\n").slice(-6);
      await shot(ide, `final-atstart-${n}`);
    }
    results.push(result);
    note(`atstart ${n}`, result);
    await stop(ide, (await ide.programs())[0]?.ports ?? [], `Stop ${n}`);
    for (const label of await ide.app.wd.execute("return [...document.querySelectorAll(\"button[aria-label^='Remove breakpoint at ']\")].map((b) => b.getAttribute('aria-label'));")) await ide.app.wd.execute("[...document.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label') === arguments[0])?.click();", [label]);
  }
  note("atstart TOTAL", { rounds: results.length, listed: results.filter((r) => r.listed.length).length, neverStopped: results.filter((r) => r.listed.length && !r.stopped).length });
});


// Where a breakpoint on the loop's closing brace stops, and that removing it ends that.
test("brace: a lone breakpoint on tally.ts:5", only("brace"), async (t) => {
  const ide = await setup(t, { name: "brace" });
  await ide.ed.open(...parts(MAIN));
  await ide.key(F5); await running(ide);
  await toggle(ide, TALLY, 5);
  assert.ok(await until(async () => (await snap(ide)).startsWith("paused"), 8000), "stops");
  note("only line 5 set", { listed: await listed(ide), at: await snap(ide) });
  await shot(ide, "final-brace");
  await toggle(ide, TALLY, 5); await ide.key(F5); await sleep(4000);
  note("removed", { listed: await listed(ide), at: await snap(ide) });
  await stop(ide, (await ide.programs())[0].ports, "Stop");
});
