// Two servers on one project, two workspaces, kill/hang/missing/old: node 07-isolation-failures.mjs <scratch> <copy of Craidd>
import { Server, write, pos, brief, NO_ATA, sleep } from "./lsp-probe.mjs"; import path from "node:path"; import fs from "node:fs"; import { spawnSync } from "node:child_process";
const [, , scratch, self] = process.argv; const o = { settings: NO_ATA, acceptRegistration: true }; const f = path.join(self, "src/lib/lsp/bridge.ts"), g = path.join(self, "src/lib/lsp/documents.ts");
const [a, b] = await Promise.all([new Server(self, o).start(), new Server(self, o).start()]); const t = a.open(f); b.open(f); a.change(f, t + "\nconst onlyInA: number = 'x';\n");
console.log("window A sees its edit", brief((await a.diags(f)).items)); console.log("window B does not", brief((await b.diags(f)).items)); console.log("memory A", a.mem().mb, "B", b.mem().mb);
const other = write(path.join(scratch, "other"), { "tsconfig.json": "{}", "x.ts": "export const x: string = 1;\n" }); const c = await new Server(other, o).start(); c.open(path.join(other, "x.ts")); console.log("second workspace", brief((await c.diags(path.join(other, "x.ts"))).items), "memory", c.mem().mb);
a.p.kill("SIGKILL"); console.log("A killed", await a.done); console.log("B after A was killed", !!(await b.at("hover", f, pos(t, "tracker.bind(fileId, binding)", 9))).result, "C", (await c.diags(path.join(other, "x.ts"))).items.length);
b.p.kill("SIGSTOP"); const hung = await b.at("hover", f, { line: 1, character: 1 }); console.log("hung server: request", hung.timeout ? "times out" : hung); 
b.p.kill("SIGCONT"); await sleep(200); console.log("resumed", !!(await b.at("hover", f, pos(t, "tracker.bind(fileId, binding)", 9))).result);
// malformed input and a bad position
const bad = await b.at("hover", f, { line: 999999, character: 5 }); console.log("position past the end", JSON.stringify(bad.error ?? bad.result)?.slice(0, 200)); console.log("alive after it", !!(await b.at("hover", f, pos(t, "tracker.bind(fileId, binding)", 9))).result);
const un = await b.at("hover", g, { line: 1, character: 1 }); console.log("document never opened", JSON.stringify(un.error ?? un.result)?.slice(0, 120)); const unk = await b.request("craidd/none", {}); console.log("unknown method", JSON.stringify(unk.error));
b.p.stdin.write("Content-Length: 9\r\n\r\n{not json"); await sleep(300); console.log("after malformed JSON:", b.exit ?? "still running");
for (const x of [b, c]) x.p.kill("SIGKILL");
const six = await new Server(self, { ...o, cmd: "tsc", initMs: 4000 }).start(); console.log("tsc 6 with --lsp:", JSON.stringify(six.initError), six.exit, spawnSync("tsc", ["--lsp", "--stdio"], { encoding: "utf8" }).stdout.slice(0, 160)); six.p.kill();
const none = await new Server(self, { ...o, cmd: "/nonexistent/tsc", initMs: 1000 }).start(); console.log("missing:", none.stderr); 
const parent = spawnSync(process.execPath, ["-e", `const c=require('child_process').spawn(process.env.TS7,['--lsp','--stdio'],{stdio:['pipe','ignore','ignore'],detached:true});console.log(c.pid);process.kill(process.pid,'SIGKILL')`], { encoding: "utf8" }); const pid = +parent.stdout; await sleep(1500); console.log("editor killed: server left behind?", fs.existsSync(`/proc/${pid}`)); process.exit(0);
