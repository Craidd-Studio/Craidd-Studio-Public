// The tool versions a release is built with, read from the files that pin them.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function pinnedTools(root) {
  const read = (file) => readFileSync(join(root, file), "utf8");
  return {
    rustc: read("rust-toolchain.toml").match(/^channel = "([^"]+)"/m)[1],
    node: read(".nvmrc").trim(),
    npm: JSON.parse(read("package.json")).engines.npm,
  };
}

export function toolMismatches(pinned, actual) {
  return Object.entries(pinned)
    .filter(([tool, version]) => actual[tool] !== version)
    .map(([tool, version]) => `${tool} is ${actual[tool]}, the pinned version is ${version}`);
}
