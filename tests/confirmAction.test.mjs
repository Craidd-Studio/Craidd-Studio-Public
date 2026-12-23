import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

// The Tauri dialog plugin makes window.confirm return a Promise, so a bare
// confirm() check never stops the action. Use lib/confirmAction and await it.
test("no source file calls window.confirm, and confirmAction is always awaited or chained", async () => {
  const root = new URL("../src/", import.meta.url);
  for (const file of await readdir(root, { recursive: true })) {
    if (!/\.tsx?$/.test(file) || file.endsWith("confirmAction.ts")) continue;
    for (const [index, line] of (await readFile(new URL(file, root), "utf8")).split("\n").entries()) {
      const where = `${file}:${index + 1}`;
      assert.doesNotMatch(line, /(?<![\w.])(?:window\.)?confirm\(/, where);
      if (line.includes("confirmAction(")) assert.match(line, /(?:await|void) confirmAction\(/, where);
    }
  }
});
