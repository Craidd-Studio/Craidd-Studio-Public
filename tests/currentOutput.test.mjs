import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

// Real stores and the real shared choice. Only the desktop IPC and unrelated stores are replaced.
const url = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const zustand = import.meta.resolve("zustand");
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
async function load(path, replacements = {}) {
  let { outputText } = ts.transpileModule(await read(path), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  for (const [name, target] of Object.entries(replacements)) outputText = outputText.replaceAll(JSON.stringify(name), JSON.stringify(target));
  return url(outputText);
}
const mocks = globalThis.__craiddCurrentOutputTest = { solution: {}, listeners: new Map() };
const solution = url(`const g=globalThis.__craiddCurrentOutputTest;
export const isFileTab=()=>false;
export const useSolution={getState:()=>g.solution,setState(){}};`);
const presentation = await load("../src/lib/outputPresentation.ts");
const debugURL = await load("../src/store/debugStore.ts", { zustand, "../lib/outputPresentation": presentation,
  "../lib/debugSource": url("export async function revealDebugSource(){}"), "./solutionStore": solution,
  "./breakpointStore": url("export const useBreakpoints={getState:()=>({points:[]})};"),
  "@tauri-apps/api/core": url("export async function invoke(){}"),
  "@tauri-apps/api/webviewWindow": url(`export const getCurrentWebviewWindow=()=>({async listen(name,callback){
    globalThis.__craiddCurrentOutputTest.listeners.set(name,callback);return()=>{};}});`) });
const buildURL = await load("../src/store/buildStore.ts", { zustand, "../lib/outputPresentation": presentation,
  "./solutionStore": solution, "./debugStore": debugURL, "../types/project": solution,
  "../lib/buildDiagnostics": url("export const appendBuildProblem=()=>[];export const decodeBuildLine=()=>({});") });
const { appendOutput, currentLog, currentOutput } = await import(presentation);
const { useDebug, listenToDebug } = await import(debugURL);
const { useBuild } = await import(buildURL);
await listenToDebug();

const debugEvent = (payload) => mocks.listeners.get("craidd:debug-state")({ payload });
const shown = () => currentOutput(useDebug.getState(), useBuild.getState());
const reason = "native execution or a breakpoint stop was not observed within 30 seconds";

async function debugSession() {
  useDebug.setState({ status: "idle" });
  await useDebug.getState().start("cargo", "/app", "debug");
  debugEvent({ status: "running", text: "Native execution observed." });
}

test.beforeEach(() => {
  mocks.solution = { clnPath: "/app/app.cln" };
  useBuild.setState({ status: "idle", output: "Old build log\n" });
});

test("an ended debug session keeps its log and the reason it ended", async () => {
  await debugSession();
  debugEvent({ status: "error", text: reason });
  debugEvent({ status: "terminated" });
  assert.match(shown(), /Building a debuggable Rust executable/);
  assert.match(shown(), new RegExp(reason));
  debugEvent({ status: "output", text: "late adapter output" });
  assert.match(shown(), /late adapter output/);
});

test("a build, a run or any other build-log message replaces an ended debug log", async () => {
  for (const write of [
    () => useBuild.setState({ output: "Starting app…\n" }),
    () => useBuild.setState((state) => ({ output: appendOutput(state.output, "Project wizard: created") })),
  ]) {
    await debugSession();
    debugEvent({ status: "terminated" });
    write();
    assert.equal(shown(), useBuild.getState().output);
  }
});

test("the output of a run after a debug error is shown", async () => {
  await debugSession();
  debugEvent({ status: "error", text: reason });
  useBuild.setState({ output: "Starting app…\n" });
  assert.equal(shown(), "Starting app…\n");
});

test("a failed launch is shown even when it repeats the same message", async () => {
  mocks.solution = {};
  await useBuild.getState().start("run");
  assert.equal(shown(), "No solution is open.\n");
  mocks.solution = { clnPath: "/app/app.cln" };
  await debugSession();
  debugEvent({ status: "terminated" });
  assert.match(shown(), /Building a debuggable/);
  mocks.solution = {};
  await useBuild.getState().start("run");
  assert.equal(shown(), "No solution is open.\n");
});

test("active debugging has priority over the build log", async () => {
  await debugSession();
  useBuild.setState({ output: "A build ran during debugging\n" });
  for (const status of ["building", "starting", "running", "paused"]) {
    debugEvent({ status });
    assert.equal(shown(), useDebug.getState().output, status);
  }
});

test("sessions the frontend did not start keep their log too", () => {
  // LDI starts a partner window's session from the backend.
  useDebug.setState({ status: "idle", output: "" });
  useBuild.setState({ output: "Build of the native library\n" });
  debugEvent({ status: "starting", text: "Starting the executable under its debugger…" });
  debugEvent({ status: "terminated" });
  assert.equal(currentLog(useDebug.getState(), useBuild.getState()), "debug");

  // A restored window resumes a session through setState.
  useDebug.setState({ status: "idle", output: "" });
  useBuild.setState({ output: "Newer build log\n" });
  useDebug.setState({ status: "running", output: "Restored debug log\n" });
  debugEvent({ status: "terminated" });
  assert.equal(shown(), "Restored debug log\n");
});

test("an empty current log falls back to the other one", () => {
  assert.equal(currentOutput({ status: "running", output: "", outputTurn: 2 }, { output: "build", outputTurn: 1 }), "build");
  assert.equal(currentOutput({ status: "idle", output: "debug", outputTurn: 0 }, { output: "", outputTurn: 1 }), "debug");
  assert.equal(currentOutput({ status: "idle", output: "", outputTurn: 0 }, { output: "", outputTurn: 0 }), "");
});

test("the Output panel and linked windows use the shared choice", async () => {
  for (const path of ["../src/components/panels/BottomPanel.tsx", "../src/store/linkedWindowsStore.ts"]) {
    const source = await read(path);
    assert.match(source, /currentOutput\(/, path);
    assert.doesNotMatch(source, /"terminated" \? debug\.output|&& debugOutput\) \|\| output/, path);
  }
});
