import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/treeKeys.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
const { treeMove } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

//  0 src (open)  1 lib (folded)  2 deep (open)  3 a.ts   4 b.ts   5 readme
const rows = [{ level: 1, expanded: true }, { level: 2, expanded: false }, { level: 2, expanded: true }, { level: 3 }, { level: 2 }, { level: 1 }];
const at = (row, ...keys) => keys.map((key) => treeMove(key, rows, row));

test("Up, Down, Home and End move between rows and stop at the ends", () => {
  assert.deepEqual(at(2, "ArrowUp", "ArrowDown", "Home", "End"), [{ to: 1 }, { to: 3 }, { to: 0 }, { to: 5 }]);
  assert.deepEqual([...at(0, "ArrowUp"), ...at(5, "ArrowDown")], [null, null]);
});

test("Right unfolds or steps in, Left folds or goes to the parent", () => {
  assert.deepEqual([...at(1, "ArrowRight"), ...at(2, "ArrowRight"), ...at(3, "ArrowRight")], ["toggle", { to: 3 }, null]);
  assert.deepEqual([...at(2, "ArrowLeft"), ...at(3, "ArrowLeft"), ...at(4, "ArrowLeft"), ...at(5, "ArrowLeft")], ["toggle", { to: 2 }, { to: 0 }, null]);
  assert.equal(treeMove("ArrowRight", [{ level: 1, expanded: true }, { level: 1 }], 0), null, "an empty folder has nothing to step into");
});

test("Enter and Space open; other keys are left alone", () => {
  assert.deepEqual(at(3, "Enter", " ", "a", "Tab", "Escape", "Delete"), ["open", "open", null, null, null, null]);
  assert.equal(treeMove("Enter", rows, -1), null);
});
