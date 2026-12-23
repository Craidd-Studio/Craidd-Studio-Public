import assert from "node:assert/strict";
import test from "node:test";
import { buildSlots } from "../src/lib/lsp/buildSlots.ts";
import { signatureContextToLsp, signatureHelpToLsp, signatureHelpToMonaco } from "../src/lib/lsp/signatureHelp.ts";
import { providerAvailable, signatureCharacters, triggerCharacters } from "../src/lib/lsp/providers.ts";
import { COMMANDS } from "../src/lib/lsp/requests.ts";

// ---- S2-12: the selected configuration's CMake slot, per C/C++ project ----

const cfg = (name, target, over = {}) => ({ name, kind: "build", target, method: "cmake", origin: "inferred", ...over });
const spec = (dir, cwd = "/sol/engine") => ({ program: "cmake", args: ["--build", dir, "--config", "Debug"], cwd });
const solution = (configs, inferred = []) => ({
  projects: [{ path: "engine/engine.craidd", language: "cpp" }, { path: "tool/tool.craidd", language: "cpp" }, { path: "app/app.craidd", language: "rust" }],
  configs, inferredConfigs: inferred,
});

test("the selected Build configuration gives its project's slot; resolution is the build store's", () => {
  const s = solution([cfg("Engine Release", "engine/engine.craidd", { origin: "user" })], [cfg("Build engine", "engine/engine.craidd")]);
  const dirs = { "Engine Release": "out/release", "Build engine": "build" };
  const slots = buildSlots(s, "Build engine", (c) => spec(dirs[c.name]));
  assert.deepEqual(slots, [{ target: "engine/engine.craidd", cwd: "/sol/engine", args: ["--build", "build", "--config", "Debug"] }]);
  assert.deepEqual(buildSlots(s, "Engine Release", (c) => spec(dirs[c.name]))[0].args[1], "out/release");
});

test("a project the selection does not target uses its own CMake build, a user one first", () => {
  const s = solution([cfg("Tool user", "tool/tool.craidd", { origin: "user" })], [cfg("Tool inferred", "tool/tool.craidd"), cfg("Build engine", "engine/engine.craidd")]);
  const slots = buildSlots(s, "Build engine", (c) => spec(c.name === "Tool user" ? "user-build" : "build", c.target.startsWith("tool") ? "/sol/tool" : "/sol/engine"));
  assert.deepEqual(slots.map((slot) => [slot.target, slot.args[1]]), [["engine/engine.craidd", "build"], ["tool/tool.craidd", "user-build"]]);
});

test("only C/C++ projects, only CMake --build slots, and never a best-fit suggestion or a run configuration", () => {
  const s = solution([
    cfg("Cargo build", "app/app.craidd", { method: "cargo" }),
    cfg("Make engine", "engine/engine.craidd", { method: "make" }),
    cfg("Run engine", "engine/engine.craidd", { kind: "run" }),
    cfg("Best fit", "tool/tool.craidd", { bestFit: true }),
  ]);
  const resolve = (c) => c.method === "make" ? { program: "make", args: ["all"], cwd: "/sol/engine" } : spec("build");
  assert.deepEqual(buildSlots(s, "Make engine", resolve), [], "no slot: the adapter falls back to clangd's own search");
  assert.deepEqual(buildSlots(s, null, () => null), []);
  assert.deepEqual(buildSlots({ projects: [{ path: "e.craidd", language: "cpp" }] }, null, () => spec("b")), [], "no configurations at all");
  const absolute = buildSlots(solution([cfg("Abs", "engine/engine.craidd")]), "Abs", () => ({ program: "/usr/bin/cmake", args: ["--build", "b"], cwd: "/sol/engine" }));
  assert.equal(absolute.length, 1, "an absolute cmake path is still CMake");
});

// ---- Signature help (every adapter) ----

const caps = (over = {}) => ({ sync: "incremental", syncUnusable: null, save: "plain", completion: null, hover: true, definition: true,
  references: false, documentSymbol: false, signatureHelp: { triggerCharacters: ["(", ","], retriggerCharacters: [")"] },
  pull: null, serverName: "clangd", serverVersion: "23.1.5", notes: [], ...over });

test("signature help is available only when negotiated and synced; its characters come from the server", () => {
  assert.equal(providerAvailable(caps(), "signatureHelp"), true);
  assert.equal(providerAvailable(caps({ signatureHelp: null }), "signatureHelp"), false);
  assert.equal(providerAvailable(caps({ signatureHelp: undefined }), "signatureHelp"), false, "an older backend sends no key");
  assert.equal(providerAvailable(caps({ syncUnusable: "x" }), "signatureHelp"), false);
  const c = caps();
  const chars = signatureCharacters(c);
  assert.deepEqual(chars, { trigger: ["(", ","], retrigger: [")"] });
  chars.trigger.push("<");
  assert.deepEqual(c.signatureHelp.triggerCharacters, ["(", ","], "not aliased");
  assert.deepEqual(signatureCharacters(caps({ signatureHelp: null })), { trigger: [], retrigger: [] });
  assert.deepEqual(triggerCharacters(c), [], "completion's characters are separate");
  assert.equal(COMMANDS.signatureHelp, "lsp_signature_help");
});

test("an LSP signature help becomes Monaco's, with untrusted Markdown and offset labels", () => {
  const value = signatureHelpToMonaco({
    activeSignature: 1, activeParameter: 1,
    signatures: [
      { label: "int add(int a, int b)", parameters: [{ label: [8, 13] }, { label: [15, 20], documentation: "second" }] },
      { label: "double add(double a, double b)", documentation: { kind: "markdown", value: "**Adds** [x](command:evil)" },
        parameters: [{ label: "double a" }, { label: "double b", documentation: { kind: "plaintext", value: "b" } }], activeParameter: 0 },
    ],
  });
  assert.equal(value.activeSignature, 1);
  assert.equal(value.activeParameter, 1);
  assert.deepEqual(value.signatures[0].parameters, [{ label: [8, 13] }, { label: [15, 20], documentation: "second" }]);
  assert.deepEqual(value.signatures[1].documentation, { value: "**Adds** [x](command:evil)", isTrusted: false, supportHtml: false });
  assert.equal(value.signatures[1].parameters[1].documentation, "b");
  assert.equal(value.signatures[1].activeParameter, 0);
});

test("malformed signature help is dropped, never thrown, and nothing to show is null", () => {
  for (const bad of [null, undefined, 3, "x", {}, { signatures: "no" }, { signatures: [] }, { signatures: [{ label: 3 }, null] }]) {
    assert.equal(signatureHelpToMonaco(bad), null, JSON.stringify(bad));
  }
  const value = signatureHelpToMonaco({ activeSignature: 9, activeParameter: -1, signatures: [{ label: "f(a)", parameters: [{ label: [2, 99] }, { label: {} }, { label: "a" }] }] });
  assert.equal(value.activeSignature, 0, "an out-of-range signature index is clamped");
  assert.equal(value.activeParameter, 0);
  assert.deepEqual(value.signatures[0].parameters, [{ label: "a" }], "offsets past the label and odd shapes are dropped");
});

test("the trigger context maps to LSP and a re-trigger echoes the active help back", () => {
  const active = signatureHelpToMonaco({ signatures: [{ label: "f(int a)", documentation: { kind: "markdown", value: "doc" }, parameters: [{ label: "int a" }] }] });
  assert.deepEqual(signatureContextToLsp({ triggerKind: 2, triggerCharacter: "(", isRetrigger: false }),
    { triggerKind: 2, triggerCharacter: "(", isRetrigger: false, active: null });
  const again = signatureContextToLsp({ triggerKind: 3, isRetrigger: true, activeSignatureHelp: active });
  assert.equal(again.triggerKind, 3);
  assert.equal(again.triggerCharacter, null);
  assert.deepEqual(again.active, { signatures: [{ label: "f(int a)", documentation: { kind: "markdown", value: "doc" }, parameters: [{ label: "int a" }] }], activeSignature: 0, activeParameter: 0 });
  assert.equal(signatureContextToLsp({ triggerKind: 7, isRetrigger: false }).triggerKind, 1, "unknown kinds are an invocation");
  assert.equal(signatureHelpToLsp(null), null);
});

// ---- IDE run N9: one project, one server ----
import { moved } from "../src/lib/lsp/launch.ts";

test("only the project's documents on another live session move to the new one", () => {
  const bindings = { "/a.cpp": { session: 1, projectId: "app" }, "/b.cpp": { session: 2, projectId: "app" }, "/c.cpp": { session: 1, projectId: "lib" },
    "/d.cpp": { session: 3, projectId: "app" }, "/e.rs": null };
  const live = (session) => session !== 3;
  assert.deepEqual(moved(Object.keys(bindings), { session: 2, projectId: "app" }, (id) => bindings[id], live), ["/a.cpp"],
    "b is already there, c is another project's, d's session has ended (a restart reattaches it), e is unbound");
  assert.deepEqual(moved([], { session: 2, projectId: "app" }, () => null, live), []);
});
