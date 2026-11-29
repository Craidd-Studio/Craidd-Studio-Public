// Linked-session red breakpoint ownership rules in the real breakpoint store.
// The debugger-side activation is covered against real lldb-dap processes by
// `cargo test --lib linked_isolation_dap -- --ignored`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = (await readFile(new URL("../src/store/breakpointStore.ts", import.meta.url), "utf8"))
  .replace('from "zustand"', `from ${JSON.stringify(import.meta.resolve("zustand"))}`);
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
} });
const store = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const { ALL_INSTANCES, activeAt, activeIn, normalizeBreakpoints, toggleFor } = store;

const FILE = "/lab/RustApp/src/main.rs";
const linked = (instanceId) => ({ instanceId, linkedIds: ["cs1", "cs2"] });
const red = (line, scope, condition = null) => ({ file: FILE, line, scope, condition });
const scopes = (points) => points.map((point) => `${point.line}:${point.scope}`);

test("a gutter click in CS1 creates a CS1-only definition that CS2 does not arm", () => {
  const points = toggleFor([], FILE, 2, linked("cs1"));
  assert.deepEqual(scopes(points), ["2:cs1"]);
  assert.equal(activeIn(points[0], "cs1"), true);
  assert.equal(activeIn(points[0], "cs2"), false);
  assert.equal(activeAt(points, FILE, 2, "cs2"), undefined);
});

test("CS2 can own an independent definition on CS1's line, and removing it keeps CS1's", () => {
  const both = toggleFor(toggleFor([], FILE, 2, linked("cs1")), FILE, 2, linked("cs2"));
  assert.deepEqual(scopes(both), ["2:cs1", "2:cs2"]);
  assert.deepEqual(scopes(toggleFor(both, FILE, 2, linked("cs2"))), ["2:cs1"]);
});

test("viewing a hidden session targets that session, not the physical window", () => {
  // CS1's window views hidden CS2: viewedBreakpointTarget() reports cs2.
  assert.deepEqual(scopes(toggleFor([], FILE, 6, linked("cs2"))), ["6:cs2"]);
});

test("All instances arms every session; removing it from one keeps it for the others", () => {
  const shared = [red(4, ALL_INSTANCES, "total > 1")];
  assert.equal(activeIn(shared[0], "cs1") && activeIn(shared[0], "cs2"), true);
  const next = toggleFor(shared, FILE, 4, { instanceId: "cs1", linkedIds: ["cs1", "cs2", "cs3"] });
  assert.deepEqual(scopes(next), ["4:cs2", "4:cs3"]);
  assert.ok(next.every((point) => point.condition === "total > 1"));
});

test("a lone window creates All instances, so a fresh reopen does not strand it", () => {
  assert.deepEqual(scopes(toggleFor([], FILE, 2, { instanceId: "solo", linkedIds: ["solo"] })), ["2:all"]);
});

test("conditions resolve to the viewed session's own definition first", () => {
  const points = [red(5, ALL_INSTANCES, "value == 1"), red(5, "cs2", "value == 2")];
  assert.equal(activeAt(points, FILE, 5, "cs2").condition, "value == 2");
  assert.equal(activeAt(points, FILE, 5, "cs1").condition, "value == 1");
});

test("normalization keeps scopes and only removes exact duplicates", () => {
  const points = normalizeBreakpoints([red(8, "cs1", " x "), red(8, "cs2"), red(8, "cs1"), red(9, "")]);
  assert.deepEqual(scopes(points), ["8:cs1", "8:cs2", "9:all"]);
  assert.equal(points[0].condition, "x");
});
