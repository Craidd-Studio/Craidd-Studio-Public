// Added with the fix, not by the verifier. SAME=1 gives both files the same text, which hid the mark coming back.
// Where a byte-order mark goes when one character is typed: position in the file × how the file came to be shown.
import { test } from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os"; import { join } from "node:path";
import { launch, openSolution } from "../../../../../../../tests/ui/lib/harness.mjs";
import { editorOf, sleep } from "../../../../../../../tests/ui/lib/editor.mjs";
import { WebDriver } from "../../../../../../../tests/ui/lib/webdriver.mjs";
const BODY = "one\ntwo\nthree\n";
// SAME=1 gives both files the same text; otherwise the last line differs.
const textOf = (f) => (process.env.SAME ? BODY : BODY.replace("three", f));
for (const shown of ["first", "first, shown again", "later"]) for (const [where, at] of [["start", "1:1"], ["middle", "2:2"], ["end", "4:1"]]) for (const mark of shown === "later" ? ["\uFEFF", ""] : ["\uFEFF"])
  test(`${shown}, ${where}`, { timeout: 100_000 }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "cui-mark-")); t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, "lab.cln"), `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["P.craidd"]\n`);
    await writeFile(join(root, "P.craidd"), `[project]\nname = "P"\nlanguage = "rust"\nroot = "."\n`);
    for (const f of ["a.txt", "b.txt"]) await writeFile(join(root, f), mark + textOf(f));
    const app = await launch("mark"); t.after(() => app.close());
    const ed = editorOf(app);
    await openSolution(app, join(root, "lab.cln"), "lab");
    const file = shown === "later" ? "b.txt" : "a.txt";
    await ed.open("a.txt"); await sleep(600);
    if (shown !== "first") { await ed.open("b.txt"); await sleep(600); }
    if (shown === "first, shown again") { await ed.open("a.txt"); await sleep(600); }
    await ed.goTo(at); await app.wd.keys("x"); await sleep(400);
    await app.wd.keys([WebDriver.KEYS.CONTROL, "s"]); await sleep(1200);
    const text = await readFile(join(root, file), "utf8");
    console.log(`# ${mark ? "marked" : "plain "} | ${shown.padEnd(18)} | ${where.padEnd(6)} | ${text === mark + textOf(file) ? "NOT SAVED" : text.startsWith("\uFEFF") ? "kept" : text.includes("\uFEFF") ? "MOVED" : mark ? "LOST" : "none"} | ${JSON.stringify(text).replaceAll("\uFEFF", "[MARK]")}`);
  });
