// What Craidd says when a tool or a permission is missing, and the colour of Rust comments, in the real IDE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLab, openSolution, switchToLabel } from "./lib/harness.mjs";
import { start } from "./lib/debugger.mjs";

const SCOPE = await readFile("/proc/sys/kernel/yama/ptrace_scope", "utf8").then((text) => text.trim(), () => "none");

async function temporary(t) {
  const folder = await mkdtemp(join(tmpdir(), "messages-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test("a refused attach names ptrace_scope", { timeout: 60_000, skip: SCOPE === "1" ? false : `needs ptrace_scope 1, and it is ${SCOPE}` }, async (t) => {
  const folder = await temporary(t);
  const ide = await start(t, "messages-attach", /never/);
  await writeFile(join(folder, "lab.cln"), `[solution]\nname = "lab"\nversion = "1.0"\nprojects = []\n`);
  await openSolution(ide.app, join(folder, "lab.cln"), "lab");
  const program = spawn("sleep", ["100"]);
  t.after(() => program.kill());
  const birth = Number((await readFile(`/proc/${program.pid}/stat`, "utf8")).split(")").at(-1).trim().split(/\s+/)[19]);
  await ide.app.invoke("attach_to_process", { requestSpec: { target: { pid: program.pid, birth }, adapter: "lldb" } });
  await ide.said(/attach: .*ptrace_scope is 1/, 30_000);
  await ide.ended();
  await ide.app.screenshot("refused");
  assert.equal(program.exitCode, null, "the program goes on");
});

test("missing tools are listed in the same order every time, and no message shows an internal ID", { timeout: 180_000 }, async (t) => {
  const bin = join(await temporary(t), "bin");
  await mkdir(bin);
  await symlink(execFileSync("sh", ["-c", "command -v WebKitWebDriver"], { encoding: "utf8" }).trim(), join(bin, "WebKitWebDriver"));
  const ide = await start(t, "messages-missing", /never/, { PATH: bin, CARGO_HOME: "/nonexistent" });
  const main = await ide.app.wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label;");
  const orders = [];
  for (let i = 0; i < 5; i++) {
    await switchToLabel(ide.app, main);
    await openLab(ide.app, "mt-lab");
    orders.push(await ide.app.waitFor("every language is named", async () => {
      const value = await ide.app.wd.execute("return document.body.innerText.match(/Tools missing\\s*(.*)/)?.[1] ?? '';");
      return { done: ["Rust:", "C++:", "C#:", "TypeScript:"].every((name) => value.includes(name)), value };
    }));
  }
  assert.deepEqual(orders, Array(5).fill("C++: g++ or clang++ · C#: .NET SDK · Rust: Cargo, rustc · TypeScript: Node.js, npm, pnpm, Yarn or Bun"));
  await ide.app.screenshot("missing");
  await ide.ed.open("RustConsole", "src", "main.rs");
  const said = await ide.app.waitFor("why there is no language server", async () => {
    const value = await ide.app.wd.execute("return [...document.querySelectorAll('[title]')].map((el) => el.title).find((text) => /language.server.*found/i.test(text)) ?? '';");
    return { done: value !== "", value };
  });
  assert.match(said, /No language server was found for Rust\. Install it/);
});

test("a Rust comment straight after an operator has the colour of a comment", { timeout: 60_000 }, async (t) => {
  const folder = await temporary(t);
  await writeFile(join(folder, "lab.cln"), `[solution]\nname = "lab"\nversion = "1.0"\nprojects = []\n`);
  await writeFile(join(folder, "colours.rs"), "fn main() {\n    let a = 1; // spaced\n    let b = a;// glued\n    let c = b;/* block */\n    let d = a +// added\n        c / 2;\n    let e = d /b;\n}\n");
  const ide = await start(t, "messages-colour", /never/);
  await openSolution(ide.app, join(folder, "lab.cln"), "lab");
  await ide.ed.open("colours.rs");
  const colours = await ide.app.waitFor("the file is coloured", async () => {
    const value = await ide.app.wd.execute(`const colour = (text) => { const el = [...document.querySelectorAll(".view-line span span")].find((span) => span.textContent.includes(text)); return el && getComputedStyle(el).color; };
      return Object.fromEntries(["fn", "main", "spaced", "glued", "block", "added", "/b"].map((text) => [text, colour(text) ?? null]));`);
    return { done: value.spaced && value.spaced !== value.main, value };
  });
  await ide.app.screenshot("colours");
  for (const text of ["glued", "block", "added"]) assert.equal(colours[text], colours.spaced, text);
  assert.notEqual(colours["/b"], colours.spaced, "a division is not a comment");
});
