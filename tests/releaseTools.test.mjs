import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinnedTools, toolMismatches } from "../scripts/release-tools.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("every place that names a tool version agrees", () => {
  const pinned = pinnedTools(root);
  for (const version of Object.values(pinned)) assert.match(version, /^\d+\.\d+\.\d+$/);
  const { engines, packageManager } = JSON.parse(read("package.json"));
  assert.equal(engines.node, pinned.node);
  assert.equal(packageManager, `npm@${pinned.npm}`);
  assert.deepEqual(JSON.parse(read("package-lock.json")).packages[""].engines, engines);
  const steps = read("docs/releases/build-release.md");
  for (const version of Object.values(pinned)) assert.ok(steps.includes(version), version);
});

test("other tool versions are named", () => {
  const pinned = { rustc: "1.0.0", node: "2.0.0", npm: "3.0.0" };
  assert.deepEqual(toolMismatches(pinned, pinned), []);
  assert.deepEqual(toolMismatches(pinned, { ...pinned, node: "2.0.1" }), ["node is 2.0.1, the pinned version is 2.0.0"]);
});
