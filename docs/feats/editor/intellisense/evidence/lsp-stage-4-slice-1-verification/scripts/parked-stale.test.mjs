// What a parked window's out-of-date server text does next: quick fixes, the way out, and C++.
import { test } from "node:test";
import assert from "node:assert/strict";
import { project, start, openSolution, switchToLabel, sleep, WebDriver, options, note, TSCONFIG, UTIL, rows } from "./lib.mjs";

const FIX = `import type { Shape } from "./util";\nclass Square implements Shape {}\nexport const made = new Square();\n`;
const P = { "Plain.craidd": "typescript" };

async function parkChangeShow(t, name, lab, path, changed) {
  const { app, ed } = await start(t, name);
  const labels = [];
  for (let n = 0; n < 2; n += 1) {
    labels.push(await openSolution(app, lab.cln, "lab"));
    await ed.open(...path);
    await ed.waitChip(/^(typescript|clangd)/);
    await sleep(2500);
  }
  await switchToLabel(app, labels[0]);
  await app.invoke("set_linked_window_visible", { targetLabel: labels[1], visible: false }); await sleep(1500);
  await lab.write(path.join("/"), changed); await sleep(1500);
  await app.invoke("set_linked_window_visible", { targetLabel: labels[1], visible: true }); await sleep(6000);
  await switchToLabel(app, labels[1]);
  await ed.waitChip(/^(typescript|clangd)/); await sleep(3000);
  return { app, ed, labels };
}

test("a quick fix after show, when lines were added on disk while parked, edits the right place", options, async (t) => {
  const lab = await project(t, { "tsconfig.json": TSCONFIG, "src/util.ts": UTIL, "src/fix.ts": FIX }, P);
  // Four comment lines are added above, as a pull might.
  const changed = `// added one\n// added two\n// added three\n// added four\n${FIX}`;
  const { app, ed } = await parkChangeShow(t, "v-park-fix", lab, ["src", "fix.ts"], changed);
  const before = await ed.text();
  note("markers after show", { squiggles: await ed.squiggles(), rows: await rows(ed) });
  let offered = [];
  let used = null;
  for (const at of ["2:9", "6:9"]) {
    await ed.goTo(at);
    offered = await ed.fixes().catch(() => []);
    if (offered.some((f) => f.includes("Implement interface"))) { used = at; break; }
    await ed.escape();
  }
  await app.screenshot("parked-fix-offered");
  note("quick fix offered at", { used, offered });
  if (!used) return;
  await app.wd.keys(WebDriver.KEYS.ENTER); await sleep(1500);
  const after = await ed.text();
  note("before", before.split("\n"));
  note("after the fix", after.split("\n"));
  await app.screenshot("parked-fix-applied");
  assert.match(after, /class Square implements Shape \{\s*size: number;?\s*\}/, "the member goes inside the class");
});

test("closing and reopening the tab brings the server back in step", options, async (t) => {
  const lab = await project(t, { "tsconfig.json": TSCONFIG, "src/util.ts": UTIL, "src/fix.ts": FIX }, P);
  const changed = `// added one\n// added two\n${FIX}export const wrong: string = 1;\n`;
  const { app, ed } = await parkChangeShow(t, "v-park-reopen", lab, ["src", "fix.ts"], changed);
  note("after show", { squiggles: await ed.squiggles(), rows: await rows(ed) });
  await ed.focus(); await app.wd.keys([WebDriver.KEYS.CONTROL, "w"]); await sleep(1500);
  await ed.open("src", "fix.ts"); await sleep(3000);
  const fresh = await rows(ed);
  note("after closing and reopening the tab", { squiggles: await ed.squiggles(), rows: fresh });
  assert.match(fresh, /fix\.ts:6:\d+ · 2322/);
});

test("C++: a file changed on disk while its window is parked", options, async (t) => {
  const cpp = `static int add(int a, int b) { return a + b; }\nint main() {\n    int total = add(1, 2);\n    return total;\n}\n`;
  const lab = await project(t, { "compile_flags.txt": "-std=c++20\n", "main.cpp": cpp }, { "Native.craidd": "cpp" });
  const changed = `// one\n// two\n${cpp.replace("int total", "const char* total")}`;
  const { app, ed } = await parkChangeShow(t, "v-park-cpp", lab, ["main.cpp"], changed);
  const found = await rows(ed);
  note("C++ after show", { editorShows: (await ed.text()).split("\n"), squiggles: await ed.squiggles(), rows: found });
  await app.screenshot("parked-cpp");
  assert.match(found, /main\.cpp:5/, "the error that is on screen at line 5 is reported");
});
