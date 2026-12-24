import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const tool = join(repo, "scripts/release-version.mjs");
const FILES = [
  "package.json",
  "package-lock.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
];
const scratch = [];
after(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
const read = (root, file) => readFileSync(join(root, file), "utf8");

// A copy of the real version files, so the test follows their real layout.
function copy() {
  const root = mkdtempSync(join(tmpdir(), "craidd-version-"));
  scratch.push(root);
  for (const file of FILES) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(repo, file), join(root, file));
  }
  return root;
}

const current = JSON.parse(read(repo, "package.json")).version;

test("the repository's version files agree", () => {
  const result = run("check");
  assert.equal(result.status, 0, result.stderr);
});

test("set changes the six places and nothing else", () => {
  const root = copy();
  assert.equal(run("set", "7.8.9", "--root", root).status, 0);
  assert.equal(run("check", "v7.8.9", "--root", root).status, 0);
  const changed = FILES.flatMap((file) => {
    const before = read(repo, file).split("\n");
    const lines = read(root, file).split("\n");
    assert.equal(lines.length, before.length, file);
    return lines.filter((line, i) => line !== before[i]);
  });
  assert.equal(changed.length, 6, changed.join("\n"));
  assert.ok(changed.every((line) => line.includes("7.8.9")));
  assert.equal(run("set", current, "--root", root).status, 0);
  for (const file of FILES) assert.equal(read(root, file), read(repo, file), file);
});

test("a mismatch in any one place fails and is named", () => {
  const places = [
    ["package.json", 0, "package.json"],
    ["package-lock.json", 0, "package-lock.json"],
    ["package-lock.json", 1, 'package-lock.json packages[""]'],
    ["src-tauri/tauri.conf.json", 0, "src-tauri/tauri.conf.json"],
    ["src-tauri/Cargo.toml", 0, "src-tauri/Cargo.toml"],
    ["src-tauri/Cargo.lock", 0, "src-tauri/Cargo.lock"],
  ];
  for (const [file, occurrence, label] of places) {
    const root = copy();
    assert.equal(run("set", "7.8.9", "--root", root).status, 0);
    let seen = 0;
    writeFileSync(join(root, file), read(root, file).replace(/7\.8\.9/g, (v) => (seen++ === occurrence ? "7.8.8" : v)));
    const result = run("check", "v7.8.9", "--root", root);
    assert.equal(result.status, 1, label);
    assert.ok(result.stderr.includes(`  ${label}: 7.8.8`), result.stderr);
    assert.equal(run("check", "--root", root).status, 1, label);
  }
});

test("a tag that differs from the files fails", () => {
  const result = run("check", "v999.0.0", "--root", copy());
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tag v999\.0\.0 says 999\.0\.0/);
});

test("a missing version writes no file", () => {
  const root = copy();
  writeFileSync(join(root, "src-tauri/Cargo.lock"), "version = 4\n");
  const result = run("set", "7.8.9", "--root", root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cargo\.lock: no version found/);
  assert.equal(read(root, "package.json"), read(repo, "package.json"));
});

test("malformed versions and tags are refused", () => {
  const root = copy();
  for (const args of [["set", "v1.2.3"], ["set", "1.2"], ["set", "01.2.3"], ["set", "1.2.3-alpha.1"], ["set"], ["check", "1.2.3"], ["check", "v1.2"], ["release"]]) {
    assert.equal(run(...args, "--root", root).status, 2, args.join(" "));
  }
  assert.equal(read(root, "package.json"), read(repo, "package.json"));
});
