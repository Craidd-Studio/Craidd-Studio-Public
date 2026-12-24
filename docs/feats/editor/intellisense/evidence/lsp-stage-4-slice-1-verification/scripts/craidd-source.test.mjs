// False errors in Craidd's own source. CRAIDD_SRC=<copy of the repository with node_modules and lab.cln>
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, openSolution, sleep, note, rows, chip, join, ownProcesses, SERVER } from "./lib.mjs";
import { memory } from "../../../../../../../tests/ui/lib/editor.mjs";

const FILES = ["src/App.tsx", "src/main.tsx", "src/monacoSetup.ts", "src/lib/lsp/bridge.ts", "src/lib/lsp/completion.ts", "src/lib/lsp/monacoTypescript.ts",
  "src/lib/languages.ts", "src/lib/shortcuts.ts", "src/store/solutionStore.ts", "src/store/buildStore.ts", "src/store/lspStore.ts", "src/store/linkedWindowsStore.ts",
  "src/components/panels/TerminalPanel.tsx", "src/components/layout/StatusBar.tsx", "src/components/sidebar/solution/SolutionExplorer.tsx",
  "src/components/dialogs/NewProjectDialog.tsx", "src/components/preferences/PreferencesDialog.tsx", "src/types/project.ts", "src/vite-env.d.ts",
  "vite.config.ts", "tests/lspTypescript.test.mjs", "tests/ui/lib/harness.mjs", "tests/ui/project-wizard.tsx"];

test("Craidd's own source shows no false errors", { timeout: 900_000 }, async (t) => {
  const { app, ed } = await start(t, "v-craidd-source", process.env.NO_SERVER ? { environment: { PATH: process.env.PATH.split(":").filter((d) => !/npm-global|ts7/.test(d)).join(":") } } : {});
  await openSolution(app, join(process.env.CRAIDD_SRC, "lab.cln"), "lab");
  const bad = [];
  for (const file of FILES) {
    await ed.open(...file.split("/"));
    await ed.waitChip(process.env.NO_SERVER ? /unavailable/ : /^typescript/, 60_000);
    await sleep(process.env.NO_SERVER ? 5000 : 2500);
    const found = { file, chip: (await chip(ed)).text, squiggles: await ed.squiggles() };
    note("file", found);
    if (found.squiggles !== 0) bad.push(found);
  }
  note("problems after all files", await rows(ed));
  for (const pid of await ownProcesses(app, SERVER)) note("server memory", await memory(pid));
  await app.screenshot("craidd-source");
  assert.deepEqual(bad, []);
});
