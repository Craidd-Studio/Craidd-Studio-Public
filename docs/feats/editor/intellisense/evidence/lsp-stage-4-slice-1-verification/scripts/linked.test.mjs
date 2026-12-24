// Two linked windows: parking, showing again, restart, and file watching afterwards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { project, start, openSolution, switchToLabel, ownProcesses, sleep, WebDriver, options, SERVER, note, TSCONFIG, UTIL, rows, chip, hoverText } from "./lib.mjs";

const MAIN = `import { addNumbers } from "./util";\nexport const total: number = addNumbers(1, 2);\n`;
const BAD = `import { addNumbers } from "./util";\nexport const total: string = addNumbers(1, 2);\n`;
const FILES = { "tsconfig.json": TSCONFIG, "src/util.ts": UTIL, "src/main.ts": MAIN, "src/other.ts": MAIN.replace("total", "other") };
const P = { "Plain.craidd": "typescript" };

async function twoWindows(t, name, lab) {
  const { app, ed } = await start(t, name);
  const labels = [];
  for (let n = 0; n < 2; n += 1) {
    labels.push(await openSolution(app, lab.cln, "lab"));
    await ed.open("src", "main.ts");
    await ed.waitChip(/^typescript$/);
    await sleep(1500);
  }
  return { app, ed, labels };
}
const visible = async (app, label, shown) => app.invoke("set_linked_window_visible", { targetLabel: label, visible: shown });
const reopen = async (app, ed, label) => {
  await visible(app, label, true);
  await sleep(6000);
  await switchToLabel(app, label);
  note("shown window", { text: (await app.wd.execute("return document.body.innerText")).replace(/\s+/g, " ").slice(0, 400), uri: await ed.uri() });
  await app.screenshot("restored");
};

test("park, show again with no change on disk", options, async (t) => {
  const lab = await project(t, FILES, P);
  const { app, ed, labels } = await twoWindows(t, "v-park-same", lab);
  await switchToLabel(app, labels[0]);
  await visible(app, labels[1], false); await sleep(1500);
  note("servers while parked", (await ownProcesses(app, SERVER)).length);
  await reopen(app, ed, labels[1]);
  note("after show", { uri: await ed.uri(), chip: (await chip(ed)).text, squiggles: await ed.squiggles() });
  await ed.open("src", "main.ts"); await ed.waitChip(/^typescript$/);
  await lab.write("src/util.ts", UTIL.replace("second: number", "second: string"));
  await sleep(3000);
  note("outside change to util.ts after show", { squiggles: await ed.squiggles(), rows: await rows(ed) });
  assert.equal(await ed.squiggles(), 1);
  note("servers after show", (await ownProcesses(app, SERVER)).length);
});

test("a file changed on disk while its window is parked: the shown window matches the disk", options, async (t) => {
  const lab = await project(t, FILES, P);
  const { app, ed, labels } = await twoWindows(t, "v-park-changed", lab);
  await switchToLabel(app, labels[0]);
  await visible(app, labels[1], false); await sleep(1500);
  // As a Git switch would: three lines added above, and the constant gets the wrong type.
  const changed = `// one\n// two\n// three\n${BAD}`;
  await lab.write("src/main.ts", changed);
  await sleep(1500);
  await reopen(app, ed, labels[1]);
  await ed.open("src", "main.ts"); await ed.waitChip(/^typescript$/);
  await sleep(4000);
  const shown = await ed.text();
  const result = { editorShows: shown.split("\n"), squiggles: await ed.squiggles(), rows: await rows(ed), hoverOnTotal: await hoverText(ed, "5:15") };
  note("after show", result);
  await app.screenshot("parked-stale");
  // Now type: the change is applied to whatever text the server holds.
  await ed.goTo("6:1"); await app.wd.keys(..."export const more = addNumbers(3, 4);"); await sleep(3000);
  note("after typing a correct line 6", { editorShows: (await ed.text()).split("\n"), squiggles: await ed.squiggles(), rows: await rows(ed), hover: await hoverText(ed, "6:15") });
  await app.screenshot("parked-stale-after-typing");
  assert.match(result.rows, /2322/, "the type error that is on disk and on screen is reported");
});

test("a tab open before parking, not reactivated, then changed on disk: other files see the new text", options, async (t) => {
  const lab = await project(t, FILES, P);
  const { app, ed, labels } = await twoWindows(t, "v-park-hidden-tab", lab);
  await ed.open("src", "util.ts"); await ed.waitChip(/^typescript$/); await sleep(800);
  await ed.open("src", "main.ts"); await sleep(800);
  await switchToLabel(app, labels[0]);
  await visible(app, labels[1], false); await sleep(1500);
  await reopen(app, ed, labels[1]);
  await ed.open("src", "main.ts"); await ed.waitChip(/^typescript$/); await sleep(2000);
  await lab.write("src/util.ts", UTIL.replace("second: number", "second: string"));
  await sleep(4000);
  const inParked = await rows(ed);
  note("window that was parked", { squiggles: await ed.squiggles(), rows: inParked });
  await app.screenshot("parked-hidden-tab");
  await switchToLabel(app, labels[0]); await sleep(1000);
  note("window that stayed", { squiggles: await ed.squiggles(), rows: await rows(ed) });
  assert.match(inParked, /2345/);
});

for (const [name, wait] of [["at once", 0], ["after the watcher had time to retire", 7000]]) {
  test(`one window: crash, then Restart ${name}; outside changes are still noticed`, options, async (t) => {
    const lab = await project(t, FILES, P);
    const { app, ed } = await start(t, `v-restart-one-${wait}`);
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "main.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
    const [pid] = await ownProcesses(app, SERVER);
    process.kill(pid, "SIGKILL");
    await ed.waitChip(/crashed/, 10_000);
    await sleep(wait);
    await app.wd.click(await app.wd.find("//button[starts-with(@aria-label,'Restart ')]"));
    await ed.waitChip(/^typescript$/, 20_000); await sleep(1500);
    note("chip title after restart", (await chip(ed)).title);
    await lab.write("src/util.ts", UTIL.replace("second: number", "second: string"));
    await ed.waitProblems((text) => /2345/.test(text), "the change after Restart", 10_000);
    await lab.write("src/util.ts", UTIL);
    await ed.waitProblems((text) => !/2345/.test(text), "and the change back", 10_000);
  });
}

test("two windows: one server crashes and restarts; both still notice outside changes; closing the other leaves it watching", options, async (t) => {
  const lab = await project(t, FILES, P);
  const { app, ed } = await start(t, "v-restart-two");
  const labels = [], pids = [];
  for (let n = 0; n < 2; n += 1) {
    labels.push(await openSolution(app, lab.cln, "lab"));
    await ed.open("src", "main.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
    pids.push((await ownProcesses(app, SERVER)).find((p) => !pids.includes(p)));
  }
  process.kill(pids[1], "SIGKILL");
  await ed.waitChip(/crashed/, 10_000);
  await switchToLabel(app, labels[0]);
  note("other window's chip while window 2 is crashed", (await chip(ed)).text);
  await switchToLabel(app, labels[1]);
  await app.wd.click(await app.wd.find("//button[starts-with(@aria-label,'Restart ')]"));
  await ed.waitChip(/^typescript$/, 20_000); await sleep(1500);
  await lab.write("src/util.ts", UTIL.replace("second: number", "second: string"));
  for (const label of labels) { await switchToLabel(app, label); await ed.waitProblems((text) => /2345/.test(text), `${label} after restart`, 10_000); }
  await app.invoke("close_linked_window", { targetLabel: labels[0] }).catch((e) => note("close", String(e)));
  await sleep(1500);
  await switchToLabel(app, labels[1]);
  await lab.write("src/util.ts", UTIL);
  await ed.waitProblems((text) => !/2345/.test(text), "the restarted window alone", 10_000);
  assert.equal((await ownProcesses(app, SERVER)).length, 1);
});

test("park, close the parked window: its server ends; the other keeps watching", options, async (t) => {
  const lab = await project(t, FILES, P);
  const { app, ed, labels } = await twoWindows(t, "v-park-close", lab);
  await switchToLabel(app, labels[0]);
  await visible(app, labels[1], false); await sleep(1500);
  await app.invoke("close_linked_window", { targetLabel: labels[1] }); await sleep(2000);
  assert.equal((await ownProcesses(app, SERVER)).length, 1, "the parked window's server ended");
  await lab.write("src/util.ts", UTIL.replace("second: number", "second: string"));
  await ed.waitProblems((text) => /2345/.test(text), "still watching", 10_000);
});

test("park, change a file that was never opened, show: the change is known", options, async (t) => {
  const lab = await project(t, FILES, P);
  const { app, ed, labels } = await twoWindows(t, "v-park-unopened", lab);
  await switchToLabel(app, labels[0]);
  await visible(app, labels[1], false); await sleep(1500);
  await lab.write("src/util.ts", UTIL.replace("second: number", "second: string"));
  await sleep(1500);
  await reopen(app, ed, labels[1]);
  await ed.waitProblems((text) => /2345/.test(text), "the change made while parked", 10_000);
});
