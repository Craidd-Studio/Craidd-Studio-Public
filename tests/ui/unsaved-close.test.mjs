// The title bar's X and Alt+F4 must not throw away unsaved files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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
  const question = () => app.waitFor("the question", async () => { const value = await asked(); return { done: /Unsaved files/.test(value), value }; }, 5_000, 50);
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
      root,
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
  await chmod(join(dropped.root, "one.txt"), 0o444);
  dropped.close();
  await question();
  assert.ok(await press("Save"));
  await app.waitFor("why it was not saved", async () => { const value = await asked(); return { done: /Could not save: one\.txt \(the file is read-only\)/.test(value), value }; }, 10_000);
  assert.equal(await dropped.disk("one.txt"), "saved\n", "a read-only file is not replaced");
  assert.ok(await press("Don't Save"));
  await dropped.gone();
  assert.equal(await dropped.disk("one.txt"), "saved\n");

  // Deleted on disk: the tab holds the only copy, though nothing was typed.
  const only = await begin("Only");
  await ed.open("one.txt");
  await rm(join(only.root, "one.txt"));
  // Asked at the very moment the tab turns red, before the other parts of Craidd have heard.
  await app.waitFor("the tab marked as deleted", async () => ({ done: await wd.execute(`
    if (!document.querySelector("[role=tab] [title='Deleted on disk']")) return false;
    window.dispatchEvent(new CustomEvent("craidd:exit-scope", { detail: "window" })); return true;`) }), 15_000, 20);
  await app.waitFor("File, Exit asks", async () => { const value = await wd.execute(`return document.querySelector("[role=dialog]")?.innerText ?? "";`); return { done: /1 file is not saved[\s\S]*one\.txt \(deleted on disk\)/.test(value), value }; }, 10_000);
  await app.screenshot("exit-question");
  await wd.execute(`[...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Manual Intervention").click();`);
  only.close();
  assert.match(await question(), /this file[\s\S]*one\.txt \(deleted on disk\)/);
  assert.ok(await press("Save"));
  await only.gone();
  assert.equal(await only.disk("one.txt"), "saved\n");

  const clean = await begin("Clean");
  await ed.open("one.txt");
  clean.close();
  await clean.gone();
});

test("a file open in a renamed folder moves with it, unsaved edit included", { timeout: 90_000 }, async (t) => {
  const app = await launch("folder-rename");
  t.after(() => app.close());
  const { wd } = app;
  const ed = editorOf(app);
  const root = await mkdtemp(join(tmpdir(), "cui-folder-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "old/deep"), { recursive: true });
  await writeFile(join(root, "old/deep/one.txt"), "saved\n");
  await writeFile(join(root, "Folder.cln"), `[solution]\nname = "Folder"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`);
  await writeFile(join(root, "Lab.craidd"), `[project]\nname = "Lab"\nlanguage = "cpp"\nroot = "."\n`);
  await openSolution(app, join(root, "Folder.cln"), "Folder");
  await ed.open("old", "deep", "one.txt");
  await ed.goTo("1:1");
  await ed.type("new ");
  await wd.execute(`const row = [...document.querySelectorAll("span, div")].filter((e) => e.childElementCount === 0 && e.textContent.trim() === "old" && e.getBoundingClientRect().left < 300).at(-1);
    const { x, y } = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x + 5, clientY: y + 5 }));`);
  await app.waitFor("Rename pressed", async () => ({ done: await wd.execute(`const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Rename…"); b?.click(); return !!b;`) }), 5_000);
  await app.waitFor("the name field", async () => ({ done: await wd.execute(`return document.activeElement?.tagName === "INPUT" && document.activeElement.value === "old";`) }), 5_000);
  await wd.execute(`document.activeElement.select();`);
  await wd.keys(...Array.from("renamed\uE007"));
  await app.waitFor("the tab at its new path", async () => { const value = await ed.uri(); return { done: value?.endsWith("/renamed/deep/one.txt"), value }; }, 10_000);
  assert.match(await ed.text(), /new saved/);
  await ed.goTo("1:1");
  await ed.type("more ");
  await wd.keys(["\uE009", "s"]);
  await app.waitFor("the edit in the renamed folder", async () => { const value = await readFile(join(root, "renamed/deep/one.txt"), "utf8"); return { done: value === "more new saved\n", value }; }, 10_000);
  assert.ok(!(await readdir(root)).includes("old"), "the old folder is not back");
});

test("the desktop's log-out dialog hears of unsaved files", { timeout: 90_000 }, async (t) => {
  const lines = (child) => { const seen = []; child.stdout.setEncoding("utf8"); let rest = ""; child.stdout.on("data", (chunk) => { const all = (rest + chunk).split("\n"); rest = all.pop(); seen.push(...all); }); return seen; };
  const until = async (what, probe) => { for (let i = 0; i < 100; i += 1) { if (probe()) return; await sleep(100); } assert.fail(what); };
  const bus = spawn("dbus-daemon", ["--session", "--nofork", "--print-address"], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => bus.kill());
  const address = lines(bus);
  await until("no private bus", () => address.length);
  const environment = { DBUS_SESSION_BUS_ADDRESS: address[0] };
  const manager = spawn("python3", [fileURLToPath(new URL("./lib/session-manager.py", import.meta.url))], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...environment } });
  t.after(() => manager.kill());
  const calls = lines(manager);
  await until("no session manager", () => calls.includes("ready"));
  const app = await launch("unsaved-logout", { environment });
  t.after(() => app.close());
  const ed = editorOf(app);
  const root = await mkdtemp(join(tmpdir(), "cui-logout-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "one.txt"), "saved\n");
  await writeFile(join(root, "Out.cln"), `[solution]\nname = "Out"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`);
  await writeFile(join(root, "Lab.craidd"), `[project]\nname = "Lab"\nlanguage = "cpp"\nroot = "."\n`);
  await openSolution(app, join(root, "Out.cln"), "Out");
  await ed.open("one.txt");
  await ed.goTo("1:1");
  assert.deepEqual(calls, ["ready"], "nothing to say while everything is saved");
  await ed.type("new ");
  await until("it did not object", () => calls.length === 2);
  assert.equal(calls[1], "Inhibit|craidd-studio|0|Some files are not saved|1");
  await app.wd.keys(["\uE009", "s"]);
  await until("it still objects", () => calls.length === 3);
  assert.equal(calls[2], "Uninhibit|7");
});

test("closing another window from the window list asks about its unsaved files", { timeout: 90_000 }, async (t) => {
  const app = await launch("unsaved-list-close");
  t.after(() => app.close());
  const { wd } = app;
  const ed = editorOf(app);
  const root = await mkdtemp(join(tmpdir(), "cui-list-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "one.txt"), "saved\n");
  await writeFile(join(root, "Two.cln"), `[solution]\nname = "Two"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`);
  await writeFile(join(root, "Lab.craidd"), `[project]\nname = "Lab"\nlanguage = "cpp"\nroot = "."\n`);
  const main = await wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label;");
  const edited = await openSolution(app, join(root, "Two.cln"), "Two");
  await ed.open("one.txt");
  await ed.goTo("1:1");
  await ed.type("new ");
  await switchToLabel(app, main);
  const other = await openSolution(app, join(root, "Two.cln"), "Two");
  await wd.execute(`document.querySelector("button[title*='linked IDE windows']").click();`);
  await app.waitFor("the other window listed as unsaved", async () => ({ done: await wd.execute(`return document.body.innerText.includes("1 unsaved");`) }), 10_000);
  await wd.execute(`[...document.querySelectorAll("button[title^='Close ']")].find((b) => b.textContent.trim() === "Close" && b.closest("div").innerText.includes("1 unsaved")).click();`);
  const click = (label) => app.waitFor(`${label} pressed`, async () => ({ done: await wd.execute(`const b = [...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === arguments[0]); b?.click(); return !!b;`, [label]) }), 10_000);
  await app.waitFor("the question", async () => { const value = await wd.execute(`return document.querySelector("[role=dialog]")?.innerText ?? "";`); return { done: /1 file is not saved[\s\S]*one\.txt/.test(value), value }; }, 10_000);
  await app.screenshot("list-question");
  await click("Save All");
  await click("Close");
  await app.waitFor("the other window closed", async () => ({ done: !(await app.invoke("get_application_windows")).some((item) => item.windowLabel === edited) }), 10_000);
  assert.ok((await app.invoke("get_application_windows")).some((item) => item.windowLabel === other), "the window with the list stays");
  assert.equal(await readFile(join(root, "one.txt"), "utf8"), "new saved\n");
});
