// Rename writes unopened files; another program then puts them back (git checkout). Does the server notice?
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { project, start, openSolution, sleep, options, note, typeCheck, at, ask, apply, saveTab, closeTabButton } from "./lib.mjs";

const M = `export function area(size: number) { return size; }\n`;
const files = () => ({ "src/m.ts": M, "src/a.ts": `import { area } from "./m";\nexport const a = area(1);\n`, "src/b.ts": `// b\n\nimport { area } from "./m";\nexport const b = area(2);\n` });
const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

for (const settle of [3000, 10000]) {
  test(`git checkout after a rename, then rename again after ${settle} ms`, options, async (t) => {
    const lab = await project(t, files());
    git(lab.root, "init", "-q"); git(lab.root, "add", "-A"); git(lab.root, "-c", "user.name=s", "-c", "user.email=s@localhost", "commit", "-qm", "s");
    const { app, ed } = await start(t, "v2-restore");
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
    await ask(app, ed, at(M, "area"), "zone");
    note("first", (await apply(app, ed)).split("\n")[0]);
    await saveTab(app, ed, "m.ts");
    await ed.press("Dismiss");
    await sleep(3000);
    git(lab.root, "checkout", "--", ".");
    await sleep(settle);
    note("status after checkout", git(lab.root, "status", "--porcelain") || "clean");
    note("editor shows", (await ed.text()).trim());
    note("problems", (await ed.problems()).replace(/\s*\n\s*/g, " | "));
    // The open tab may still show the old name; F2 sits at the same place either way.
    const list = await ask(app, ed, at(M, "area"), "other").catch((e) => e.message.slice(0, 200));
    note("second rename", list.replace(/\s+/g, " "));
    await app.screenshot("second");
    if (/Nothing has been changed yet/.test(list)) {
      const said = await apply(app, ed);
      note("second said", said.replace(/\s+/g, " ").slice(0, 200));
      if (/Renamed/.test(said)) { await saveTab(app, ed, "m.ts"); note("type check", typeCheck(lab.root).replace(/\S*cui-v-\w+\//g, "").trim() || "clean"); note("diff", git(lab.root, "diff", "--stat")); }
    }
  });
}

// The same, with the declaring file closed and opened again so that the editor shows the restored text.
for (const how of ["after a rename and git checkout", "CONTROL: another program writes the files, then git checkout, no rename"]) {
  test(`reopen then rename, ${how}`, options, async (t) => {
    const lab = await project(t, files());
    git(lab.root, "init", "-q"); git(lab.root, "add", "-A"); git(lab.root, "-c", "user.name=s", "-c", "user.email=s@localhost", "commit", "-qm", "s");
    const { app, ed } = await start(t, "v2-restore-reopen");
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
    if (how.startsWith("CONTROL")) {
      for (const [path, text] of Object.entries(files())) await lab.write(path, text.replace(/\barea\b/g, "zone"));
      await sleep(3000);
    } else {
      await ask(app, ed, at(M, "area"), "zone");
      await apply(app, ed);
      await saveTab(app, ed, "m.ts");
      await ed.press("Dismiss");
      await sleep(3000);
    }
    git(lab.root, "checkout", "--", ".");
    await sleep(5000);
    await closeTabButton(app, "m.ts"); await sleep(800);
    await ed.open("src", "m.ts"); await sleep(3000);
    note("editor shows", (await ed.text()).trim());
    note("problems", (await ed.problems()).replace(/\s*\n\s*/g, " | "));
    const list = await ask(app, ed, at(M, "area"), "other");
    note("list", list.replace(/\s+/g, " "));
    await app.screenshot("reopened-list");
    if (!/Nothing has been changed yet/.test(list)) return;
    const said = await apply(app, ed);
    note("said", said.replace(/\s+/g, " ").slice(0, 200));
    if (/Renamed/.test(said)) { await saveTab(app, ed, "m.ts"); note("type check", typeCheck(lab.root).replace(/\S*cui-v-\w+\//g, "").trim() || "clean"); note("diff", git(lab.root, "diff", "--stat")); await app.screenshot("after"); }
  });
}

// The declaring file stays open with the renamed text; ask, wait, ask again.
for (const how of ["after a rename", "CONTROL after outside writes"]) {
  test(`no reopen, ${how}`, options, async (t) => {
    const lab = await project(t, files());
    git(lab.root, "init", "-q"); git(lab.root, "add", "-A"); git(lab.root, "-c", "user.name=s", "-c", "user.email=s@localhost", "commit", "-qm", "s");
    const { app, ed } = await start(t, "v2-restore-open");
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
    if (how.startsWith("CONTROL")) {
      for (const [path, text] of Object.entries(files())) await lab.write(path, text.replace(/\barea\b/g, "zone"));
      await sleep(3000);
      await ed.command("Revert File").catch(() => {});
    } else {
      await ask(app, ed, at(M, "area"), "zone");
      await apply(app, ed);
      await saveTab(app, ed, "m.ts");
      await ed.press("Dismiss");
      await sleep(3000);
    }
    note("editor shows before checkout", (await ed.text()).trim());
    git(lab.root, "checkout", "--", ".");
    await sleep(5000);
    for (const n of [1, 2]) {
      const list = await ask(app, ed, at(M, "area"), "other");
      note(`ask ${n}`, { editor: (await ed.text()).trim(), answer: list.replace(/\s+/g, " ") });
      await ed.press("Cancel").catch(() => ed.press("Close"));
      await sleep(15_000);
    }
  });
}
