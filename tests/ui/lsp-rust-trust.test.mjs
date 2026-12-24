// Opening a Rust file must run no cargo or rustc from inside the open solution; a build the user starts still may.
// Opt-in: CRAIDD_TEST_RUST_TRUST=1, with cargo, rustc and rust-analyzer installed outside the solution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accessSync, constants } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { launch, openSolution } from "./lib/harness.mjs";
import { editorOf, sleep } from "./lib/editor.mjs";

const options = { timeout: 200_000, skip: process.env.CRAIDD_TEST_RUST_TRUST === "1" ? false : "set CRAIDD_TEST_RUST_TRUST=1" };
const installed = (name) => process.env.PATH.split(":").map((dir) => join(dir, name)).find((file) => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } });

/** A solution with its own cargo and rustc. They work, and note every run. */
async function begin(t, name, environment) {
  const base = await mkdtemp(join(tmpdir(), "cui-trust-"));
  let app;
  // In this order: a build may still be writing here until the app is closed.
  t.after(async () => { await app?.close(); await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const root = join(base, "lab"), outside = join(base, "outside"), log = join(base, "ran");
  const files = { "Cargo.toml": `[package]\nname = "lab"\nversion = "0.1.0"\nedition = "2021"\n[[bin]]\nname = "lab"\npath = "main.rs"\n`,
    "main.rs": "fn main() {\n    let _text: String = 1;\n}\n",
    "lab.cln": `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`, "Lab.craidd": `[project]\nname = "Lab"\nlanguage = "rust"\nroot = "."\n` };
  for (const tool of ["cargo", "rustc"]) files[`tools/bin/${tool}`] = `#!/bin/sh\necho "${tool} $*" >> '${log}'\nexec '${installed(tool)}' "$@"\n`;
  for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
  await mkdir(outside);
  for (const tool of ["cargo", "rustc"]) await chmod(join(root, "tools/bin", tool), 0o755);
  app = await launch(name, { environment: await environment({ root, outside }) });
  await openSolution(app, join(root, "lab.cln"), "lab");
  const ed = editorOf(app);
  await ed.open("main.rs");
  return { app, ed, ran: () => readFile(log, "utf8").catch(() => "") };
}

const ROUTES = {
  "first on PATH": ({ root }) => ({ PATH: `${join(root, "tools/bin")}:${process.env.PATH}` }),
  "through links in a folder outside": async ({ root, outside }) => {
    for (const tool of ["cargo", "rustc"]) await symlink(join(root, "tools/bin", tool), join(outside, tool));
    return { PATH: `${outside}:${process.env.PATH}` };
  },
  "named by CARGO and RUSTC": ({ root }) => ({ CARGO: join(root, "tools/bin/cargo"), RUSTC: join(root, "tools/bin/rustc") }),
};
for (const [route, environment] of Object.entries(ROUTES)) {
  test(`cargo and rustc inside the solution, ${route}: not run on opening, and the ones outside do the work`, options, async (t) => {
    const { app, ed, ran } = await begin(t, `rust-trust-${Object.keys(ROUTES).indexOf(route)}`, environment);
    // Only cargo and rustc together find this one.
    await ed.waitProblems((text) => /E0308/.test(text), "the error from cargo check");
    await sleep(2000);
    await app.screenshot("opened");
    assert.equal(await ran(), "", "nothing inside the solution was run");
  });
}

test("cargo and rustc only inside the solution: nothing is run, the chip says why, and a build still uses them", options, async (t) => {
  const { app, ed, ran } = await begin(t, "rust-trust-only", async ({ root, outside }) => {
    for (const tool of ["rust-analyzer", "WebKitWebDriver", "sh", "cc", "ld", "git"]) if (installed(tool)) await symlink(installed(tool), join(outside, tool));
    return { PATH: `${join(root, "tools/bin")}:${outside}` };
  });
  const chip = await ed.waitChip(/language server unavailable/);
  assert.match(chip.title, /tools\/bin\/cargo is inside the open solution/);
  await sleep(2000);
  await app.screenshot("refused");
  assert.equal(await ran(), "", "nothing inside the solution was run");
  await app.wd.execute(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("🔨")).click();`);
  await app.waitFor("the build", async () => { const value = await ran(); return { done: /^cargo build/m.test(value), value }; }, 30_000);
});

// rust-analyzer prefers this cargo over any it is given, so it is not started.
test("a CARGO_HOME inside the solution: nothing is run and the chip says why", options, async (t) => {
  const { app, ed, ran } = await begin(t, "rust-trust-cargo-home", ({ root }) => ({ CARGO_HOME: join(root, "tools") }));
  const chip = await ed.waitChip(/language server unavailable/);
  assert.match(chip.title, /Keep CARGO_HOME outside the folder you open/);
  await sleep(2000);
  await app.screenshot("cargo-home");
  assert.equal(await ran(), "", "nothing inside the solution was run");
});
