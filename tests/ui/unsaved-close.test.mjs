// The title bar's X and Alt+F4 must not throw away unsaved files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, openSolution, switchToLabel } from "./lib/harness.mjs";
import { editorOf, sleep } from "./lib/editor.mjs";

const CLOSE = fileURLToPath(new URL("./lib/close-window.py", import.meta.url));
const skip = process.env.GDK_BACKEND === "x11" ? false : "needs GDK_BACKEND=x11, to send the window a close request";

test("closing a window asks about its unsaved files", { timeout: 180_000, skip }, async (t) => {
  const app = await launch("unsaved-close");
  t.after(() => app.close());
  const { wd } = app;
  const main = await wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label;");
  const ed = editorOf(app);
  const asked = () => wd.execute(`return document.querySelector("[role=alertdialog]")?.innerText ?? "";`);
  const question = () => app.waitFor("the question", async () => { const value = await asked(); return { done: /Unsaved changes/.test(value), value }; }, 5_000, 50);
  const press = (text) => wd.execute(`const b = [...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent === arguments[0]); b?.click(); return !!b;`, [text]);

  const begin = async (name) => {
    await switchToLabel(app, main);
    const root = await mkdtemp(join(tmpdir(), "cui-close-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    for (const file of ["one.txt", "two.txt"]) await writeFile(join(root, file), "saved\n");
    await writeFile(join(root, `${name}.cln`), `[solution]\nname = "${name}"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`);
    await writeFile(join(root, "Lab.craidd"), `[project]\nname = "Lab"\nlanguage = "cpp"\nroot = "."\n`);
    await openSolution(app, join(root, `${name}.cln`), name);
    const handles = (await wd.windowHandles()).length;
    return {
      disk: (file) => readFile(join(root, file), "utf8"),
      edit: async (file, text) => { await ed.open(file); await ed.goTo("1:1"); await ed.type(text); },
      close: () => execFileSync("python3", [CLOSE, `Craidd Studio - ${name}`]),
      gone: () => app.waitFor(`${name} closed`, async () => ({ done: (await wd.windowHandles()).length === handles - 1 }), 10_000, 50),
      stays: async () => { await sleep(1_500); assert.equal((await wd.windowHandles()).length, handles, "the window is still open"); },
    };
  };

  const kept = await begin("Kept");
  await kept.edit("one.txt", "new ");
  kept.close(); // At once: the other windows and the backend have not heard of the edit yet.
  assert.match(await question(), /this file[\s\S]*one\.txt/);
  await app.screenshot("question");
  await sleep(3_200);
  kept.close(); // Again, and later than a dead page is given up.
  await kept.stays();
  assert.ok(await press("Cancel"));
  await kept.stays();
  assert.equal(await asked(), "");
  assert.match(await ed.text(), /new saved/, "Cancel keeps the edit");
  assert.equal(await kept.disk("one.txt"), "saved\n");
  await kept.edit("two.txt", "more ");
  kept.close();
  assert.match(await question(), /these 2 files[\s\S]*one\.txt[\s\S]*two\.txt/);
  assert.ok(await press("Save All"));
  await kept.gone();
  assert.deepEqual([await kept.disk("one.txt"), await kept.disk("two.txt")], ["new saved\n", "more saved\n"]);

  const dropped = await begin("Dropped");
  await dropped.edit("one.txt", "new ");
  dropped.close();
  await question();
  assert.ok(await press("Don't Save"));
  await dropped.gone();
  assert.equal(await dropped.disk("one.txt"), "saved\n");

  const clean = await begin("Clean");
  await ed.open("one.txt");
  clean.close();
  await clean.gone();
});
