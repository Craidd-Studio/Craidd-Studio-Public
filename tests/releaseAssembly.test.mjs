import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = join(repo, "scripts/assemble-release.mjs");
const scratch = [];
after(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A small repository holding the real version files.
function checkout() {
  const root = mkdtempSync(join(tmpdir(), "craidd-assembly-"));
  scratch.push(root);
  for (const file of ["package.json", "package-lock.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(repo, file), join(root, file));
  }
  git(root, "init", "-q");
  commit(root);
  return root;
}
const git = (root, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: root });
const commit = (root) => (git(root, "add", "-A"), git(root, "commit", "-qm", "c", "--allow-empty"));
const run = (root, ...args) => spawnSync(process.execPath, [script, "--check", "--root", root, ...args], { encoding: "utf8" });
const version = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version;

test("a clean, matching checkout is accepted", () => {
  const root = checkout();
  for (const args of [[], ["--tag", `v${version}`]]) assert.equal(run(root, ...args).status, 0, run(root, ...args).stderr);
});

test("a changed or untracked file is refused", () => {
  for (const file of ["package.json", "new.txt"]) {
    const root = checkout();
    writeFileSync(join(root, file), "\n", { flag: "a" });
    const result = run(root);
    assert.equal(result.status, 1, file);
    assert.match(result.stderr, /tree is not clean/);
  }
});

test("versions that differ from each other or from a tag are refused", () => {
  const differing = checkout();
  const lock = join(differing, "src-tauri/Cargo.lock");
  writeFileSync(lock, readFileSync(lock, "utf8").replace(`name = "craidd-studio"\nversion = "${version}"`, 'name = "craidd-studio"\nversion = "999.0.0"'));
  commit(differing);
  assert.match(run(differing).stderr, /version mismatch/);

  assert.match(run(checkout(), "--tag", "v999.0.0").stderr, /version mismatch/);

  const tagged = checkout();
  git(tagged, "tag", "v999.0.0");
  const result = run(tagged);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tag v999\.0\.0/);
});

test("a tag on another commit is refused", () => {
  const root = checkout();
  git(root, "tag", `v${version}`);
  commit(root);
  assert.match(run(root, "--tag", `v${version}`).stderr, /is not on this commit/);
});

test("the script has no way to publish", () => {
  const source = readFileSync(script, "utf8");
  assert.doesNotMatch(source, /"(push|upload|gh|curl)"/);
  for (const [, verb] of source.matchAll(/output\("git", \["([a-z-]+)"(?!, "--(?:list|points-at))/g)) {
    assert.ok(["status", "rev-parse"].includes(verb), verb);
  }
});
