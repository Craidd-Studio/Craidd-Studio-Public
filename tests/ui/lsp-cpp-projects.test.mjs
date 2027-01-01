// Ordinary C and C++ projects keep their code help while clangd may start no other program.
// Opt-in: CRAIDD_TEST_CPP_PROJECTS=1, with clangd, CMake, Ninja, GCC and Clang installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { launch, openSolution } from "./lib/harness.mjs";
import { editorOf, ownProcesses } from "./lib/editor.mjs";

const options = { timeout: 120_000, skip: process.env.CRAIDD_TEST_CPP_PROJECTS === "1" ? false : "set CRAIDD_TEST_CPP_PROJECTS=1" };
const CPP20 = "#include <concepts>\n#include <iostream>\n#include <ranges>\n#include <vector>\ntemplate <std::integral T> T twice(T n) { return n * 2; }\nint main() {\n  std::vector<int> all{1, 2, 3};\n  for (int n : all | std::views::transform(twice<int>)) std::cout << n;\n  return 0;\n}\n";
const C = "#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\nint main(void) {\n  char *text = malloc(8);\n  strcpy(text, \"ok\");\n  puts(text);\n  free(text);\n  return 0;\n}\n";

async function begin(t, name, files, prepare) {
  const base = await mkdtemp(join(tmpdir(), "cui-cpp-projects-")), root = join(base, "lab");
  let app;
  t.after(async () => { await app?.close(); await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const all = { "lab.cln": `[solution]\nname = "lab"\nversion = "1.0"\nprojects = ["Lab.craidd"]\n`, "Lab.craidd": `[project]\nname = "Lab"\nlanguage = "cpp"\nroot = "."\n`, ...files({ base, root }) };
  for (const [path, text] of Object.entries(all)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
  await prepare?.({ base, root });
  app = await launch(name);
  await openSolution(app, join(root, "lab.cln"), "lab");
  return { app, ed: editorOf(app), base };
}
const cmake = (language, standard) => `cmake_minimum_required(VERSION 3.28)\nproject(Lab LANGUAGES ${language})\n${standard}\nadd_executable(app main.${language === "C" ? "c" : "cpp"})\n`;

for (const [compiler, language, standard, source] of [
  // GCC 16 already defaults to C++20, and CMake then names no standard for clangd to read unless extensions are off.
  ["g++", "CXX", "set(CMAKE_CXX_STANDARD 20)\nset(CMAKE_CXX_EXTENSIONS OFF)", CPP20],
  ["clang++", "CXX", "set(CMAKE_CXX_STANDARD 20)", CPP20],
  ["gcc", "C", "set(CMAKE_C_STANDARD 17)", C],
]) {
  test(`a CMake project built with ${compiler} has no false errors and reports a real one`, options, async (t) => {
    const file = language === "C" ? "main.c" : "main.cpp";
    const { app, ed } = await begin(t, `cpp-projects-${compiler.replaceAll("+", "p")}`, () => ({ "CMakeLists.txt": cmake(language, standard), [file]: source, "broken.h": "#pragma once\nint broken() { return missing_name; }\n" }),
      ({ root }) => execFileSync("cmake", ["-S", root, "-B", join(root, "build"), "-G", "Ninja", `-DCMAKE_${language}_COMPILER=${compiler}`, "-DCMAKE_EXPORT_COMPILE_COMMANDS=ON"], { stdio: "ignore" }));
    await ed.open("broken.h");
    await ed.waitChip(/^clangd/);
    await ed.waitProblems((text) => /missing_name/.test(text), "the real error");
    await ed.open(file);
    await app.waitFor("clangd has read the file", async () => ({ done: (await ownProcesses(app, /^\S*clangd .*--compile-commands-dir=/)).length === 1 }));
    await new Promise((r) => setTimeout(r, 3000));
    await ed.waitProblems((text) => /missing_name/.test(text) && !/file not found|main\.c/.test(text), "only the real error");
    await app.screenshot("opened");
  });
}

for (const named of [false, true]) {
  test(`a header only a special compiler knows is ${named ? "found once the project names its folder" : "shown as missing, and the compiler is not run"}`, options, async (t) => {
    const { ed, base, app } = await begin(t, `cpp-projects-sdk-${named}`, ({ base, root }) => ({
      "CMakeLists.txt": cmake("CXX", ""), "main.cpp": "#include <sdk.h>\nint main() { return SDK; }\n", "../sdk/include/sdk.h": "#define SDK 1\n",
      "../sdk/bin/sdk-g++": `#!/bin/sh\necho ran >> '${base}/ran'\nexec g++ -isystem '${base}/sdk/include' "$@"\n`,
      "build/CMakeCache.txt": `CMAKE_HOME_DIRECTORY:INTERNAL=${root}\n`,
      "build/compile_commands.json": JSON.stringify([{ directory: root, file: join(root, "main.cpp"), command: `${base}/sdk/bin/sdk-g++ -c main.cpp` }]),
      ...(named ? { ".clangd": `CompileFlags:\n  Add: ["-isystem${base}/sdk/include"]\n` } : {}) }), ({ base }) => chmod(join(base, "sdk/bin/sdk-g++"), 0o755));
    await ed.open("main.cpp");
    await ed.waitChip(/^clangd/);
    await ed.waitProblems((text) => named ? /No problems/.test(text) : /sdk\.h/.test(text), named ? "no missing header" : "the missing header");
    await app.screenshot("opened");
    assert.equal(await readFile(join(base, "ran"), "utf8").catch(() => ""), "");
  });
}
