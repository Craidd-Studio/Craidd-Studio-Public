// The debuggers that existed before: a plain Rust program and a C++ program, in the real IDE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { project, note, flat, watch, condition, pause, status, ownListeners, shot, openSolution, start, sleep, F5, F9, F10, F11, SHIFT, ESCAPE } from "./lib.mjs";

const RUST = `use std::thread;

struct Item { name: &'static str, qty: u32 }

fn add(total: u32, item: &Item) -> u32 {
    let next = total + item.qty;
    next
}

fn main() {
    let items = [Item { name: "pen", qty: 2 }, Item { name: "book", qty: 9 }, Item { name: "bag", qty: 30 }];
    let mut total = 0;
    for item in &items {
        total = add(total, item);
    }
    println!("total {total} {}", items[0].name);
    loop { thread::sleep(std::time::Duration::from_millis(100)); }
}
`;
const CPP = `#include <chrono>
#include <cstdio>
#include <thread>
#include <vector>

int add(int total, int qty) {
    int next = total + qty;
    return next;
}

int main() {
    std::vector<int> items{2, 9, 30};
    int total = 0;
    for (int qty : items) {
        total = add(total, qty);
    }
    std::printf("total %d\\n", total);
    std::fflush(stdout);
    for (;;) std::this_thread::sleep_for(std::chrono::milliseconds(100));
}
`;
const LABS = {
  rust: { files: { "Cargo.toml": `[package]\nname = "vrust"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n`, "src/main.rs": RUST, "web/notes.ts": "const a = 1;\nconsole.log(a);\n" },
    config: { language: "rust", method: "cargo", command: "cargo build" }, file: ["src", "main.rs"], call: 14, inside: 6, program: /\/debug\/vrust( |$)/ },
  cpp: { files: { "CMakeLists.txt": "cmake_minimum_required(VERSION 3.16)\nproject(vcpp CXX)\nset(CMAKE_CXX_STANDARD 17)\nadd_executable(vcpp main.cpp)\n", "main.cpp": CPP, "web/notes.ts": "const a = 1;\nconsole.log(a);\n" },
    config: { language: "cpp", method: "cmake", command: "cmake --build build" }, file: ["main.cpp"], call: 15, inside: 7, program: /\/build\/(Debug\/)?vcpp( |$)/ },
};

for (const [name, lab] of Object.entries(LABS)) {
  test(`${name}: breakpoints, steps, values, condition, pause and Stop`, { timeout: 200_000, skip: process.env.ONLY && !name.includes(process.env.ONLY) }, async (t) => {
    const { cln } = await project(lab.files, lab.config);
    const ide = await start(t, `v-existing-${name}`, lab.program);
    await openSolution(ide.app, cln, "lab");
    const path = lab.file.join("/"), leaf = lab.file.at(-1);
    await ide.breakpoint("web/notes.ts", 2); // A TypeScript breakpoint in the same solution must not disturb LLDB.
    await ide.breakpoint(path, lab.call);
    await ide.key(F5);
    await ide.at(`${leaf}:${lab.call}`, 120_000);
    note("first stop", await ide.session());
    note("stack", flat(await ide.section("Call stack")));
    note("variables", flat(await ide.section("Variables")));
    note("watch", await watch(ide, "total + 100", /\+ 100\s+100\b/));
    await ide.ed.goTo(`${lab.call}:10`);
    note("hover", await ide.ed.hover().then(flat).catch((error) => `no hover: ${error.message.slice(0, 100)}`));
    await ide.app.wd.keys(ESCAPE);
    await ide.key(F11);
    await ide.app.waitFor("inside add", async () => { const s = await ide.session(); return { done: s.status === "paused" && s.where.startsWith(`${leaf}:`) && Number(s.where.split(":")[1]) <= lab.inside, value: s }; }, 15_000, 100);
    note("step in", await ide.session());
    note("stack inside", flat(await ide.section("Call stack")));
    await ide.key(F10);
    await sleep(1200);
    note("step over", await ide.session());
    await ide.key([SHIFT, F11]);
    await sleep(1500);
    note("step out", await ide.session());
    await condition(ide, lab.call, "total > 5");
    await ide.key(F5);
    await ide.app.waitFor("conditional stop", async () => { const s = await ide.session(); const v = await ide.section("Variables"); return { done: s.status === "paused" && s.where === `${leaf}:${lab.call}` && /total\s*11/.test(v), value: [s, flat(v)] }; }, 20_000, 100);
    note("condition stop", flat(await ide.section("Variables")));
    await shot(ide, `${name}-conditional-stop`);
    await ide.ed.goTo(String(lab.call)); await ide.key(F9);
    await ide.key(F5);
    await status(ide, /running/);
    note("output", flat((await ide.said(/total 41/)).slice(-500)));
    const running = await ide.programs();
    note("listening while running", { programs: running, all: await ownListeners(ide) });
    assert.equal(running.length, 1);
    assert.deepEqual(running[0].ports, []);
    await pause(ide);
    await status(ide, /paused/);
    note("pause", await ide.session());
    await ide.key(F10);
    await sleep(1500);
    note("step after pause", await ide.session());
    await ide.key([SHIFT, F5]);
    await ide.ended();
    await ide.app.waitFor("program gone", async () => ({ done: (await ide.programs()).length === 0 }), 8_000, 100);
    note("after Stop", await ide.session());
    // A second start after Stop, stopped while paused.
    await ide.breakpoint(path, lab.call);
    await ide.key(F5);
    await ide.at(`${leaf}:${lab.call}`, 120_000);
    await ide.key([SHIFT, F5]);
    await ide.ended();
    await ide.app.waitFor("program gone", async () => ({ done: (await ide.programs()).length === 0 }), 8_000, 100);
    note("restart and Stop while paused", "OK");
  });
}
