// Control for "no quick fix edits another file": what the server itself offers at the same places.
// TS7=<native tsc> node probe-crossfile-fixes.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Server, write, sleep, uri, NO_ATA, TS7 } from "../../lsp-stage-4-qualification/lsp-probe.mjs";

const root = write(fs.mkdtempSync(path.join(os.tmpdir(), "probe-")), {
  "tsconfig.json": `{ "compilerOptions": { "strict": true, "noEmit": true }, "include": ["src"] }`,
  "src/lib.ts": `export interface Shape { size: number }\nexport class Box { width = 1 }\nfunction hidden() { return 1; }\n`,
  "src/member.ts": `import { Box } from "./lib";\nexport const h = new Box().height;\n`,
  "src/method.ts": `import { Box } from "./lib";\nnew Box().grow(2);\n`,
  "src/unexported.ts": `import { hidden } from "./lib";\nexport const v = hidden();\n`,
  "src/excess.ts": `import type { Shape } from "./lib";\nexport const s: Shape = { size: 1, colour: 2 };\n`,
});
// The quick-fix capability Craidd declares (caps.rs), which the qualification helper predates.
const server = await new Server(root, { settings: NO_ATA, caps: (c) => { c.textDocument.codeAction = { dynamicRegistration: false, isPreferredSupport: true, disabledSupport: true, codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix"] } } }; } }).start();
for (const name of ["member.ts", "method.ts", "unexported.ts", "excess.ts"]) {
  const file = path.join(root, "src", name);
  server.open(file);
  await sleep(300);
  for (const d of (await server.diags(file)).items) {
    const r = await server.request("textDocument/codeAction", { textDocument: { uri: uri(file) }, range: d.range, context: { diagnostics: [d], only: ["quickfix"], triggerKind: 1 } });
    console.log(name, d.code, JSON.stringify((r.result ?? []).map((a) => ({ title: a.title, edits: Object.keys(a.edit?.changes ?? {}).concat((a.edit?.documentChanges ?? []).map((c) => c.textDocument?.uri)).map((u) => path.basename(u)), command: a.command?.command }))));
  }
}
await server.stop();
fs.rmSync(root, { recursive: true, force: true });
