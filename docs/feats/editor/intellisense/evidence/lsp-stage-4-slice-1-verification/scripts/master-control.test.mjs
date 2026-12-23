// Control for the hide and show cases on master: the same errors, in a window that is never hidden.
import { test } from "node:test";
import { project, start, openSolution, sleep, options, note, rows } from "./lib.mjs";

const RUST = `fn add(a: i32, b: i32) -> i32 { a + b }\nfn main() {\n    let total: String = add(1, 2);\n    println!("{total}");\n}\n`;
const CPP = `static int add(int a, int b) { return a + b; }\nint main() {\n    const char* total = add(1, 2);\n    return total != 0;\n}\n`;
for (const [language, chip, path, projects, files, text] of [
  ["Rust", /^rust-analyzer$/, ["src", "main.rs"], { "Crate.craidd": "rust" }, { "Cargo.toml": `[package]\nname = "crate_one"\nversion = "0.1.0"\nedition = "2021"\n` }, RUST],
  ["C++", /^clangd/, ["main.cpp"], { "Native.craidd": "cpp" }, { "compile_flags.txt": "-std=c++20\n" }, CPP],
]) test(`${language}: never hidden`, options, async (t) => {
  const lab = await project(t, { ...files, [path.join("/")]: `// one\n// two\n${text}` }, projects);
  const { app, ed } = await start(t, `control-${language}`);
  await openSolution(app, lab.cln, "lab");
  await ed.open(...path); await ed.waitChip(chip, 60_000); await sleep(8000);
  note(language, { squiggles: await ed.squiggles(), rows: await rows(ed) });
});
