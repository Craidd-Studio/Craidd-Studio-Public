import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinnedTools, toolMismatches } from "../scripts/release-tools.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("the pins are exact and the build steps use them", () => {
  const pinned = pinnedTools(root);
  assert.deepEqual(Object.keys(pinned), ["rustc", "node", "npm"]);
  for (const version of Object.values(pinned)) assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(read(".nvmrc").trim(), pinned.node);
  const steps = read("docs/releases/build-release.md");
  for (const version of Object.values(pinned)) assert.ok(steps.includes(version), version);
  assert.ok(steps.includes(`rustup default ${pinned.rustc}`));
});

test("other tool versions are named", () => {
  const pinned = { rustc: "1.0.0", node: "2.0.0", npm: "3.0.0" };
  assert.deepEqual(toolMismatches(pinned, pinned), []);
  assert.deepEqual(toolMismatches(pinned, { ...pinned, node: "2.0.1" }), ["node is 2.0.1, the pinned version is 2.0.0"]);
});
