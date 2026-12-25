// The tool versions a release is built with. Only the release reads them
// (release-tools.json), so contributors' own tools are not switched.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function pinnedTools(root) {
  return JSON.parse(readFileSync(join(root, "scripts/release-tools.json"), "utf8"));
}

export function toolMismatches(pinned, actual) {
  return Object.entries(pinned)
    .filter(([tool, version]) => actual[tool] !== version)
    .map(([tool, version]) => `${tool} is ${actual[tool]}, the pinned version is ${version}`);
}
