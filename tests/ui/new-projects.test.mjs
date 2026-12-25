// A project that the wizard has just made builds, runs and debugs with the toolbar's own buttons, in the real IDE.
// Each action gets a project of its own, so none profits from a folder that another one prepared.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSolution, switchToLabel } from "./lib/harness.mjs";
import { start } from "./lib/debugger.mjs";

const installed = (name) => process.env.PATH.split(":").some((folder) => existsSync(join(folder, name)));
// The newest target the wizard offers that this computer's SDK can build and run.
const runtimes = installed("dotnet") ? execFileSync("dotnet", ["--list-runtimes"], { encoding: "utf8" }) : "";
const dotnet = ["net11.0", "net10.0", "net9.0", "net8.0"].find((name) => runtimes.includes(`Microsoft.NETCore.App ${name.slice(3)}`)) ?? "net10.0";
const PROJECTS = [
  { template: "rust-console", needs: ["cargo"], run: /Hello from Rust!/, debug: ["src/main.rs", 2] },
  { template: "cpp-console", needs: ["cmake", "g++"], run: /Hello from C\+\+!/, debug: ["src/main.cpp", 4] },
  { template: "csharp-console", needs: ["dotnet"], run: /Hello from C#!/ },
  { template: "csharp-webapi", needs: ["dotnet"] }, // It serves until stopped, so it is only built.
];

for (const { template, needs, run, debug } of PROJECTS) {
  const missing = needs.filter((name) => !installed(name));
  if (debug && !installed("lldb-dap")) missing.push("lldb-dap");
  test(`${template}: a new project works with the toolbar`, { timeout: 300_000, skip: missing.length ? `needs ${missing.join(", ")}` : false }, async (t) => {
    const parent = await mkdtemp(join(tmpdir(), "new-projects-"));
    const ide = await start(t, `new-projects-${template}`, new RegExp(`${parent}/.*/app`));
    t.after(() => rm(parent, { recursive: true, force: true }));
    const { app } = ide;
    const main = await app.wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label;");
    const create = async (name, change = (text) => text) => {
      await switchToLabel(app, main);
      const request = { templateId: template, name, parent, setupConfigs: true, dotnetFramework: dotnet, solutionPath: null };
      const { token } = await app.invoke("preview_project_creation", { request });
      await app.invoke("create_project_from_template", { request, expectedToken: token });
      const solution = join(parent, name, `${name}.cln`);
      await writeFile(solution, change(await readFile(solution, "utf8")));
      await openSolution(app, solution, name);
    };
    const press = (kind) => app.waitFor(`${kind} pressed`, async () => ({ done: await app.wd.execute(`
      const button = [...document.querySelectorAll("button")].find((el) => el.title.startsWith(arguments[0] + " — "));
      if (!button || button.disabled) return false; button.click(); return true;`, [kind]) }), 20_000, 100);
    const finished = async () => {
      const text = await ide.said(/exited with code|Build order completed|Error:|Could not/, 200_000);
      assert.doesNotMatch(text, /Error:|Could not|code [1-9]/);
      return text;
    };

    if (template.startsWith("csharp")) {
      const button = (text) => app.waitFor(`${text} pressed`, async () => ({ done: await app.wd.execute(`
        const button = [...document.querySelectorAll("button")].find((el) => el.textContent.includes(arguments[0]) && !el.disabled);
        button?.click(); return !!button;`, [text]) }));
      await button("Create Project Wizard");
      await button("C#");
      await button("Next");
      await app.waitFor(`the wizard preselects ${dotnet}`, async () => { const value = await app.wd.execute(`return document.querySelector(".pw-field select")?.value ?? null;`); return { done: value === dotnet, value }; });
      await app.screenshot("wizard");
      await button("Cancel");
    }
    await create("Built");
    await press("Build");
    await finished();
    await app.screenshot("built");
    if (run) {
      await create("Ran");
      await press("Run");
      assert.match(await finished(), run);
    }
    if (debug) {
      await create("Debugged");
      await ide.breakpoint(...debug);
      await press("Debug");
      await ide.at(`${debug[0].split("/").at(-1)}:${debug[1]}`, 120_000);
      await app.screenshot("debugged");
    }
    if (template === "rust-console") {
      // `cargo run` hands a bare argument to the program, so Debug has to as well.
      await create("Arguments", (text) => {
        const changed = text.split(/^(?=\[\[config\]\])/m).map((block) => /^kind = "debug"/m.test(block) ? block.replace("args = []", 'args = ["two words"]') : block).join("");
        assert.notEqual(changed, text, "the Debug configuration's profile takes an argument");
        return changed;
      });
      await ide.breakpoint(...debug);
      await press("Debug");
      await ide.at("main.rs:2", 60_000);
    }
    if (template === "cpp-console") {
      // The toolbar shows the Run configuration's profile, which the Debug configuration does not have.
      const profile = `[[config.profile]]\nname = "Profile 1"\nargs = ["one"]\n\n`;
      await create("Unshared", (text) => text.replace(/^default_config = .*$/m, 'default_config = "Run"').split(/^(?=\[\[)/m).map((block) => {
        if (/^kind = "run"/m.test(block)) return `${block.trimEnd().replace(/^name = .*$/m, 'name = "Run"')}\n\n${profile}`;
        return block.replace(/^run = .*$/m, 'run = "Run"');
      }).join(""));
      await press("Debug");
      assert.match(await ide.said(/profile of "Run"/, 20_000), /Note: "Profile 1" is a profile of "Run", so its arguments and variables are not used here/);
      await app.screenshot("unshared-profile");
      // What "+ Add profile" makes, once selected. The name is no build type, and breakpoints need a debug build.
      let added = 0;
      await create("Profiled", (text) => text.split(/^(?=\[\[)/m).map((block) => {
        if (!/^kind = "debug"/m.test(block)) return block;
        added += 1;
        return `${block.trimEnd().replace("\n", '\ndefault_profile = "Profile 1"\n')}\n\n[[config.profile]]\nname = "Profile 1"\n[config.profile.env]\n"GREETING" = "first=1 second=2"\n\n`;
      }).join(""));
      assert.equal(added, 1, "the project has one Debug configuration");
      await ide.breakpoint(...debug);
      await press("Debug");
      await ide.at("main.cpp:4", 60_000);
      assert.match(await readFile(join(parent, "Profiled/build/CMakeCache.txt"), "utf8"), /^CMAKE_BUILD_TYPE:\w+=Debug$/m);
      await app.screenshot("profiled");
    }
  });
}
