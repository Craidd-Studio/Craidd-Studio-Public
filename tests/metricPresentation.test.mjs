import { test } from "node:test";
import assert from "node:assert/strict";
import { lonePoints } from "../src/components/profiling/metricPresentation.ts";

const graph = (...breaks) => ({ vertices: breaks.map((breakBefore, row) => ({ row, x: row, value: row, breakBefore })) });
const rows = (g) => lonePoints(g).map((p) => p.row);

test("a value the line cannot reach gets its own mark", () => {
  assert.deepEqual(rows(graph(true)), [0], "a chart zoomed to one row");
  assert.deepEqual(rows(graph(true, true, false, true)), [0, 3], "values cut off by gaps, but not the joined pair");
  assert.deepEqual(rows(graph(false, false, false)), [], "an unbroken line needs none");
  assert.deepEqual(rows({}), []);
});
