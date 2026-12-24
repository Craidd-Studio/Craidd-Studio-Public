// All or nothing: change the disk between the list and Rename, and make the write itself fail partway.
import { test } from "node:test";
import { spawn } from "node:child_process";
import { project, start, openSolution, sleep, options, note, snapshot, differ, leftovers, typeCheck, at, ask, apply, revert, tabs, clickTab, saveTab, chmod, unlink, symlink, writeFile, mkdtemp, tmpdir, join } from "./lib.mjs";

const M = `export function area(size: number) { return size; }\n`;
const u = (n) => `import { area } from "./m";\nexport const v${n} = area(1);\n`;
const small = () => ({ "src/m.ts": M, "src/sub/u1.ts": u(1).replace("./m", "../m"), "src/u2.ts": u(2), "src/later.ts": `export const nothing = 1;\n` });
const restore = async (lab, files) => {
  await chmod(lab.path("src/sub"), 0o755);
  for (const [path, text] of Object.entries(files)) { await unlink(lab.path(path)).catch(() => {}); await lab.write(path, text); await chmod(lab.path(path), 0o644); }
  await unlink(lab.path("src/brand.ts")).catch(() => {});
};

const CHANGES = {
  "listed file deleted": (lab) => unlink(lab.path("src/u2.ts")),
  "listed file made read-only": (lab) => chmod(lab.path("src/u2.ts"), 0o444),
  "listed file's folder made unwritable": (lab) => chmod(lab.path("src/sub"), 0o555),
  "listed file's text changed": (lab) => lab.write("src/u2.ts", `// theirs\n${u(2)}`),
  "open file changed on disk": (lab) => lab.write("src/m.ts", `// theirs\n${M}`),
  "listed file replaced by a link leaving the solution": async (lab) => { const far = join(await mkdtemp(join(tmpdir(), "cui-far-")), "far.ts"); await writeFile(far, u(2)); await unlink(lab.path("src/u2.ts")); await symlink(far, lab.path("src/u2.ts")); },
  "a new use added to a file not in the list": (lab) => lab.write("src/later.ts", `import { area } from "./m";\nexport const nothing = area(9);\n`),
  "a new file that uses the name": (lab) => lab.write("src/brand.ts", `import { area } from "./m";\nexport const brand = area(9);\n`),
};

test("disk changes between the list and Rename, pressed at once and two seconds later", { timeout: 600_000 }, async (t) => {
  const files = small();
  const lab = await project(t, files);
  const { app, ed } = await start(t, "v2-between");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
  const clean = await snapshot(lab.root);
  for (const [title, change] of Object.entries(CHANGES).filter(([k]) => !process.env.ONLY || new RegExp(process.env.ONLY).test(k))) {
    for (const wait of [0, 2000]) {
      const list = await ask(app, ed, at(M, "area"), "zone").catch(async (error) => {
        await app.screenshot("no-answer");
        note(`${title} (${wait} ms) no dialog`, { tabs: await tabs(app), text: await ed.text(), chip: (await ed.chip()).text, again: await ask(app, ed, at(M, "area"), "zone").catch((e) => e.message.slice(0, 120)) });
        return ask(app, ed, at(M, "area"), "zone");
      });
      if (!/Nothing has been changed yet/.test(list)) { note(title, { listRefused: list }); await ed.press("Cancel"); continue; }
      await change(lab);
      const theirs = await snapshot(lab.root);
      if (wait) await sleep(wait);
      const said = await apply(app, ed);
      const after = await snapshot(lab.root);
      const applied = /Renamed/.test(said);
      let check = null;
      if (applied) { await saveTab(app, ed, "m.ts"); check = typeCheck(lab.root).trim() || "clean"; }
      note(`${title} (${wait} ms)`, { applied, said: said.replace(/\s+/g, " ").slice(0, 420), changedByCraidd: differ(theirs, after), leftovers: await leftovers(lab.root), check });
      await app.screenshot(`between-${title.replace(/\W+/g, "-")}-${wait}`);
      if (applied) { await ed.press("Dismiss"); } else { await ed.press("Cancel"); }
      await restore(lab, files);
      await sleep(2500);
      note("back to clean", differ(clean, await snapshot(lab.root)));
    }
  }
});

// A tight loop in its own process: waits for a sign of the write, then breaks something.
const saboteur = (root, when, what) => spawn(process.execPath, ["-e", `
  const fs = require("fs"), p = require("path"), root = ${JSON.stringify(root)};
  const has = (f, w) => { try { return fs.readFileSync(p.join(root, f), "utf8").includes(w); } catch { return false; } };
  const staged = (d) => fs.readdirSync(p.join(root, d)).some((n) => n.startsWith(".craidd-save"));
  const end = Date.now() + 90000;
  while (Date.now() < end) { if (${when}) { ${what}; console.log("fired", Date.now()); process.exit(0); } }
  console.log("never"); `], { stdio: ["ignore", "pipe", "inherit"] });
const fired = (child) => new Promise((done) => { let out = ""; child.stdout.on("data", (d) => { out += d; }); child.on("exit", () => done(out.trim().split(" ")[0])); });

const N = 600;
const pad = (i) => String(i).padStart(3, "0");
const many = () => {
  const files = { "src/m.ts": M };
  for (let i = 0; i < N; i += 1) for (const d of ["a", "z"]) files[`src/${d}/f${pad(i)}.ts`] = `import { area } from "../m";\nexport const ${d}${i} = area(${i});\n`;
  return files;
};
const count = async (lab, files) => {
  let renamed = 0, old = 0, other = [];
  for (const [path, text] of Object.entries(files)) {
    if (!path.includes("/f")) continue;
    const now = await lab.read(path);
    if (now === text) old += 1; else if (now === text.replaceAll("area", "zone")) renamed += 1; else other.push(path);
  }
  return { old, renamed, other };
};
const FAULTS = {
  "a later folder made unwritable after the first file was replaced": [`has("src/a/f000.ts", "zone")`, `fs.chmodSync(p.join(root, "src/z"), 0o555)`],
  "a later file changed after the first file was replaced": [`has("src/a/f000.ts", "zone")`, `fs.writeFileSync(p.join(root, "src/z/f599.ts"), "// theirs\\n")`],
  "a file changed while new contents were being prepared": [`staged("src/a")`, `fs.writeFileSync(p.join(root, "src/z/f599.ts"), "// theirs\\n")`],
  "a folder made unwritable while new contents were being prepared": [`staged("src/a")`, `fs.chmodSync(p.join(root, "src/z"), 0o555)`],
  "a replaced file and a later one both changed": [`has("src/a/f001.ts", "zone")`, `fs.writeFileSync(p.join(root, "src/a/f000.ts"), "// theirs\\n"); fs.writeFileSync(p.join(root, "src/z/f599.ts"), "// theirs\\n")`],
  "the folder of replaced files made unwritable and a later file changed": [`has("src/a/f001.ts", "zone")`, `fs.chmodSync(p.join(root, "src/a"), 0o555); fs.writeFileSync(p.join(root, "src/z/f599.ts"), "// theirs\\n")`],
};
for (const [title, [when, what]] of Object.entries(FAULTS)) {
  test(`partway: ${title}`, options, async (t) => {
    const files = many();
    const lab = await project(t, files);
    const { app, ed } = await start(t, "v2-partway");
    await openSolution(app, lab.cln, "lab");
    await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(3000);
    const list = await ask(app, ed, at(M, "area"), "zone");
    note("list", list.split("\n").filter(Boolean).slice(0, 2).join(" "));
    const child = saboteur(lab.root, when, what); const result = fired(child);
    await sleep(300);
    const said = await apply(app, ed);
    note("fault", await result);
    note("said", said.replace(/\s+/g, " ").slice(0, 700));
    note("files", await count(lab, files).then((c) => ({ ...c, other: c.other.slice(0, 5) })));
    note("leftovers", (await leftovers(lab.root)).length);
    note("open tab", { tabs: await tabs(app), text: await ed.text() });
    await app.screenshot(title.replace(/\W+/g, "-"));
  });
}

test("Revert that fails partway", options, async (t) => {
  const files = many();
  const lab = await project(t, files);
  const { app, ed } = await start(t, "v2-revert-partway");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(3000);
  await ask(app, ed, at(M, "area"), "zone");
  await apply(app, ed);
  note("after rename", await count(lab, files));
  const child = saboteur(lab.root, `has("src/a/f000.ts", "{ area }")`, `fs.chmodSync(p.join(root, "src/z"), 0o555)`); const result = fired(child);
  await sleep(300);
  const said = await revert(app, ed);
  note("fault", await result);
  note("said", said.replace(/\s+/g, " ").slice(0, 700));
  note("files", await count(lab, files));
  note("leftovers", (await leftovers(lab.root)).length);
  note("open tab", { tabs: await tabs(app), text: await ed.text() });
  await app.screenshot("revert-partway");
  await chmod(lab.path("src/z"), 0o755);
  note("second try says", await revert(app, ed) || "(panel gone)");
  note("files after second try", await count(lab, files));
});
