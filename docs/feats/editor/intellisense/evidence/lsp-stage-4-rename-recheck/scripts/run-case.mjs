// One rename in a fresh IDE: the program must print the same before and after, or the rename must be refused.
import { execFileSync } from "node:child_process";
import { project, start, openSolution, sleep, note, snapshot, differ, typeCheck, at, ask, apply, saveTab, readFile } from "./lib.mjs";

const run = (file, root) => { try { return execFileSync("node", [file], { cwd: root, encoding: "utf8", stdio: "pipe", timeout: 10_000 }).trim(); } catch (error) { return `THROWS ${String(error.stderr).split("\n").find((l) => /Error/.test(l)) ?? ""}`; } };
export const out = (root, language) => {
  if (language === "javascript") return { types: typeCheck(`${root}/jsconfig.json`), prints: run("src/main.cjs", root) };
  const types = typeCheck(`${root}/tsconfig.json`);
  execFileSync("rm", ["-rf", `${root}/out`]);
  try { execFileSync(`${process.env.CRAIDD_TEST_TS7}/tsc`, ["-p", root, "--noEmit", "false", "--outDir", `${root}/out`], { stdio: "pipe" }); } catch {}
  return { types, prints: run("out/main.js", root) };
};

/** `spec`: files, the file and place to press F2, the new name, and other files to open first. */
export async function renameCase(t, language, title, { files, file, needle, n = 1, skip = 0, name, open = [] }) {
  const config = language === "javascript"
    ? { "jsconfig.json": `{ "compilerOptions": { "checkJs": true, "noEmit": true, "module": "nodenext", "moduleResolution": "nodenext", "strict": false }, "include": ["src"] }\n` }
    : { "tsconfig.json": `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "nodenext", "moduleResolution": "nodenext", "target": "es2022", "rootDir": "src" }, "include": ["src"] }\n` };
  const lab = await project(t, { ...files, ...config }, { "Plain.craidd": language });
  if (language === "javascript") execFileSync("rm", [lab.path("tsconfig.json")]);
  const { app, ed } = await start(t, "v3-case");
  try {
    await openSolution(app, lab.cln, "lab");
    for (const other of open) { await ed.open(...other.split("/")); await sleep(600); }
    await ed.open(...file.split("/")); await ed.waitChip(/^typescript/); await sleep(1500);
    const before = out(lab.root, language);
    execFileSync("rm", ["-rf", lab.path("out")]);
    const clean = await snapshot(lab.root);
    const list = await ask(app, ed, at(files[file], needle, n, skip), name);
    if (!/Nothing has been changed yet/.test(list)) {
      note(title, { result: "REFUSED", why: list.replace(/\S*cui-v-\w+\//g, "").replace(/\s+/g, " ").slice(0, 330), changed: differ(clean, await snapshot(lab.root)), before: before.prints });
      return;
    }
    const opened = [...list.matchAll(/^(\S+)\n\s*open$/gm)].map((m) => m[1]);
    const said = await apply(app, ed);
    if (!/Renamed/.test(said)) { note(title, { result: "REFUSED AT RENAME", why: said.replace(/\s+/g, " ").slice(0, 330), changed: differ(clean, await snapshot(lab.root)) }); return; }
    for (const f of opened) await saveTab(app, ed, f.split("/").pop());
    const after = out(lab.root, language);
    execFileSync("rm", ["-rf", lab.path("out")]);
    const changed = differ(clean, await snapshot(lab.root));
    const same = before.prints === after.prints && after.types === before.types;
    const texts = {};
    for (const f of changed) texts[f] = await readFile(lab.path(f), "utf8");
    note(title, { result: same ? "OK" : "BROKEN", before: before.prints, after: after.prints, types: after.types.replace(/\S*cui-v-\w+\//g, "").trim().slice(0, 300) || "clean", texts });
    if (!same) await app.screenshot(title.replace(/\W+/g, "-"));
  } catch (error) { note(title, { result: "SCRIPT ERROR", error: error.message.slice(0, 250) }); }
  finally { await app.close(); }
}
