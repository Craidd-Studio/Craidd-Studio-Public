// Without a server installed, and a use inside generated output.
import { test } from "node:test";
import { project, launch, start, openSolution, sleep, options, note, snapshot, differ, at, ask, F2 } from "./lib.mjs";
import { editorOf } from "../../../../../../../tests/ui/lib/editor.mjs";

const M = `export function area(size: number) { return size; }\n`;
const U = `import { area } from "./m";\nexport const v = area(1);\n`;

test("no TypeScript 7 installed", options, async (t) => {
  const lab = await project(t, { "src/m.ts": M, "src/u.ts": U });
  const app = await launch("v2-no-server", { environment: { PATH: "/usr/bin:/bin" } });
  t.after(() => app.close());
  const ed = editorOf(app);
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "m.ts"); await sleep(3000);
  await ed.goTo(at(M, "area")); await app.wd.keys(F2); await sleep(1500);
  note("chip", (await ed.chip()).text);
  note("F2 says", await ed.renaming() || "(nothing)");
  await app.screenshot("no-server");
});

test("a use inside a generated folder", options, async (t) => {
  const lab = await project(t, { "src/m.ts": M, "dist/u.ts": `import { area } from "../src/m";\nexport const v = area(1);\n`,
    "tsconfig.json": `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "esnext", "moduleResolution": "bundler" }, "include": ["src", "dist"] }\n` });
  const { app, ed } = await start(t, "v2-generated");
  await openSolution(app, lab.cln, "lab");
  await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(2000);
  const clean = await snapshot(lab.root);
  note("answer", await ask(app, ed, at(M, "area"), "zone"));
  note("disk", differ(clean, await snapshot(lab.root)));
});
