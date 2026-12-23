import assert from "node:assert/strict";
import test from "node:test";
import { diagnosticsAt, editsWithin, fixesToMonaco } from "../src/lib/lsp/codeActions.ts";
import { describedMessage, DiagnosticsModel, noteApplies } from "../src/lib/lsp/diagnostics.ts";
import { configureTypescript, registerTypescriptFallback, UNSEEN_MODULE_CODES } from "../src/lib/lsp/monacoTypescript.ts";

const r = (l1, c1, l2, c2) => ({ start: { line: l1, character: c1 }, end: { line: l2, character: c2 } });
const URI = "file:///p/a%20b.ts";
const edit = (newText = "x") => ({ range: r(0, 0, 0, 1), newText });

test("a fix is asked for the diagnostics that touch the cursor or selection", () => {
  const items = [{ range: r(1, 4, 1, 8), message: "a" }, { range: r(3, 0, 5, 2), message: "b" }];
  const at = (range) => diagnosticsAt(items, range).map((d) => d.message);
  assert.deepEqual(at(r(1, 8, 1, 8)), ["a"], "the cursor right after it");
  assert.deepEqual(at(r(1, 9, 1, 9)), []);
  assert.deepEqual(at(r(4, 9, 4, 9)), ["b"], "inside a longer one");
  assert.deepEqual(at(r(0, 0, 9, 0)), ["a", "b"]);
});

test("only a fix whose every edit is in this file is offered (S4-7b)", () => {
  assert.equal(editsWithin({ changes: { [URI]: [edit(), edit()] } }, URI).length, 2);
  assert.equal(editsWithin({ changes: { "file:///p/a b.ts": [edit()] } }, URI).length, 1, "the same file, spelled differently");
  assert.equal(editsWithin({ changes: { [URI]: [edit()], "file:///p/other.ts": [edit()] } }, URI), null);
  assert.equal(editsWithin({ documentChanges: [{ textDocument: { uri: URI, version: 1 }, edits: [edit()] }] }, URI).length, 1);
  assert.equal(editsWithin({ documentChanges: [{ textDocument: { uri: URI }, edits: [edit()] }, { kind: "create", uri: "file:///p/new.ts" }] }, URI), null, "creates a file");
  assert.equal(editsWithin({ changes: {} }, URI), null);
  assert.equal(editsWithin({ changes: { [URI]: [{ newText: "x" }] } }, URI), null, "malformed");
  assert.equal(editsWithin(undefined, URI), null);
});

test("fixes become versioned Monaco edits; commands, disabled and foreign fixes are left out", () => {
  const at = { uri: URI, resource: "uri", versionId: 7, markers: ["m"] };
  const good = { title: "Add import", isPreferred: true, edit: { changes: { [URI]: [{ range: r(2, 1, 2, 3), newText: "y" }] } } };
  const fixes = fixesToMonaco([good, { ...good, command: { command: "x" } }, { ...good, disabled: { reason: "" } },
    { title: "Elsewhere", edit: { changes: { "file:///q.ts": [edit()] } } }, { title: "No edit" }, null], at);
  assert.deepEqual(fixes, [{ title: "Add import", kind: "quickfix", isPreferred: true, diagnostics: ["m"], edit: { edits: [{ resource: "uri", versionId: 7,
    textEdit: { range: { startLineNumber: 3, startColumn: 2, endLineNumber: 3, endColumn: 4 }, text: "y" } }] } }]);
  assert.deepEqual(fixesToMonaco(null, at), []);
});

test("the adapter's words are added to the diagnostics it names, wherever they are shown", () => {
  const notes = [{ codes: ["5102"], contains: "", append: "Your build is not affected.", chip: null }, { codes: ["5102"], contains: "'baseUrl'", append: "", chip: "baseUrl is ignored" }];
  const item = { range: r(0, 0, 0, 1), code: 5102, message: "Option 'baseUrl' has been removed." }, other = { ...item, code: 2307 };
  assert.equal(describedMessage(notes, item), "Option 'baseUrl' has been removed. Your build is not affected.");
  assert.equal(describedMessage(notes, other), other.message);
  assert.equal(describedMessage(undefined, item), item.message);
  const model = new DiagnosticsModel();
  model.apply(1, "file:///p/tsconfig.json", "push", [item], () => false);
  assert.equal(model.problems(() => null, (_, d) => describedMessage(notes, d))[0].message, describedMessage(notes, item));
  assert.equal(model.some(1, (d) => noteApplies(notes[1], d)), true);
  assert.equal(model.some(2, (d) => noteApplies(notes[1], d)), false, "another session");
  assert.deepEqual([model.uris(1).length, model.uris(2).length], [1, 0]);
});

// ---- Monaco's own support ----

/** Monaco, as far as the fallback uses it. The adapters answer with their own name. */
function fakeMonaco() {
  const calls = [], providers = {}, markers = {}, models = [];
  const model = (id, language) => { const m = { id, version: 1, disposed: false, isDisposed: () => m.disposed, getLanguageId: () => language, getVersionId: () => m.version }; models.push(m); return m; };
  const provider = (kind) => (language, p) => { providers[`${language}:${kind}`] = p; };
  const defaults = () => ({ mode: null, options: null, diag: { noSemanticValidation: false },
    setModeConfiguration(v) { this.mode = v; }, setCompilerOptions(v) { this.options = v; }, getDiagnosticsOptions() { return this.diag; }, setDiagnosticsOptions(v) { this.diag = v; } });
  const fixes = [
    { description: "here", changes: [{ fileName: "f", textChanges: [1] }] },
    { description: "both", changes: [{ fileName: "f", textChanges: [1] }, { fileName: "g", textChanges: [1] }] },
  ];
  const client = { getCodeFixesAtPosition: async () => fixes };
  const getWorker = async () => async () => client;
  const adapter = (method) => class { constructor(...args) { this.worker = args.at(-1); } async [method](m) { calls.push(`${method}:${m.id}`); await fakeMonaco.hold; return method; } };
  const monaco = {
    typescript: { typescriptDefaults: defaults(), javascriptDefaults: defaults(), getTypeScriptWorker: getWorker, getJavaScriptWorker: getWorker },
    editor: { getModels: () => models.filter((m) => !m.disposed), setModelMarkers: (m, owner, list) => { markers[`${m.id}:${owner}`] = list; } },
    languages: Object.fromEntries(["CompletionItem", "SignatureHelp", "Hover", "Definition", "Reference", "DocumentSymbol", "DocumentHighlight", "CodeAction", "Rename"]
      .map((kind) => [`register${kind}Provider`, provider(kind)])),
  };
  const tsMode = {
    LibFiles: class {}, SuggestAdapter: adapter("provideCompletionItems"), SignatureHelpAdapter: adapter("provideSignatureHelp"), QuickInfoAdapter: adapter("provideHover"),
    DefinitionAdapter: adapter("provideDefinition"), ReferenceAdapter: adapter("provideReferences"), OutlineAdapter: adapter("provideDocumentSymbols"),
    DocumentHighlightAdapter: adapter("provideDocumentHighlights"),
    CodeActionAdaptor: class { constructor(worker) { this.worker = worker; }
      async provideCodeActions() { return { actions: (await (await this.worker("f")).getCodeFixesAtPosition("f")).map((f) => ({ title: f.description, edit: { edits: [{ versionId: undefined }] } })) }; } },
    DiagnosticsAdapter: class { constructor(_lib, _defaults, id) { this.id = id; for (const m of models) if (m.getLanguageId() === id) void this._doValidate(m); }
      async _doValidate(m) { calls.push(`validate:${m.id}`); await fakeMonaco.hold; monaco.editor.setModelMarkers(m, this.id, ["error"]); } },
  };
  return { monaco, tsMode, calls, providers, markers, model };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Monaco's own features are off except formatting, rename included, and unseen modules are not errors (S4-6, S4-7a)", () => {
  const { monaco, tsMode, providers } = fakeMonaco();
  configureTypescript(monaco.typescript);
  registerTypescriptFallback(monaco, tsMode, { answers: () => true, subscribe() {} });
  for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
    assert.deepEqual(Object.entries(defaults.mode).filter(([, on]) => on).map(([name]) => name), ["documentRangeFormattingEdits", "onTypeFormattingEdits"]);
    assert.equal(defaults.options.jsx, 4);
    assert.deepEqual(defaults.diag, { noSemanticValidation: false, diagnosticCodesToIgnore: UNSEEN_MODULE_CODES });
  }
  assert.ok([2307, 2688].every((code) => UNSEEN_MODULE_CODES.includes(code)), "a missing module or `reference types` package is only unseen");
  assert.equal("typescript:Rename" in providers || "javascript:Rename" in providers, false);
});

test("the fallback answers only without a server, and drops an answer a server overtook", async () => {
  const { monaco, tsMode, calls, providers, model } = fakeMonaco();
  let answers = false;
  registerTypescriptFallback(monaco, tsMode, { answers: () => answers, subscribe() {} });
  const file = model("f", "typescript");
  const ask = [["CompletionItem", "provideCompletionItems"], ["SignatureHelp", "provideSignatureHelp"], ["Hover", "provideHover"], ["Definition", "provideDefinition"],
    ["Reference", "provideReferences"], ["DocumentSymbol", "provideDocumentSymbols"], ["DocumentHighlight", "provideDocumentHighlights"], ["CodeAction", "provideCodeActions"]];
  for (const [kind, method] of ask) assert.equal(await providers[`typescript:${kind}`][method](file), null, kind);
  assert.deepEqual(calls, [], "the worker is never asked, so it never starts");
  answers = true;
  for (const [kind, method] of ask.slice(0, -1)) assert.equal(await providers[`javascript:${kind}`][method](file), method);
  let release;
  fakeMonaco.hold = new Promise((resolve) => { release = resolve; });
  const late = providers["typescript:Hover"].provideHover(file);
  answers = false;
  release();
  assert.equal(await late, null);
  fakeMonaco.hold = undefined;
});

test("Monaco's fixes are kept only when they stay in the file, and only for the version they were made for (S4-7b)", async () => {
  const { monaco, tsMode, providers, model } = fakeMonaco();
  registerTypescriptFallback(monaco, tsMode, { answers: () => true, subscribe() {} });
  const file = model("f", "typescript");
  file.version = 12;
  assert.deepEqual((await providers["typescript:CodeAction"].provideCodeActions(file)).actions, [{ title: "here", edit: { edits: [{ versionId: 12 }] } }]);
});

test("a server taking over clears Monaco's markers, also from a check still running; losing it brings them back", async () => {
  const { monaco, tsMode, calls, markers, model } = fakeMonaco();
  const file = model("f", "typescript"), script = model("g", "javascript");
  let answers = true, changed;
  const listeners = [];
  registerTypescriptFallback(monaco, tsMode, { answers: (m) => answers || m === script, subscribe: (run) => listeners.push(run) });
  changed = () => listeners.forEach((run) => run());
  await settle();
  assert.deepEqual(markers, { "f:typescript": ["error"], "g:javascript": ["error"] });
  let release;
  fakeMonaco.hold = new Promise((resolve) => { release = resolve; });
  changed();
  answers = false;
  changed();
  assert.deepEqual(markers["f:typescript"], [], "cleared at once");
  release();
  await settle();
  fakeMonaco.hold = undefined;
  assert.deepEqual(markers["f:typescript"], [], "the check that was running does not put them back");
  assert.deepEqual(markers["g:javascript"], ["error"], "a document without a server keeps its own");
  const before = calls.length;
  changed();
  assert.equal(calls.length, before, "nothing changed for any document: nothing is checked again");
  answers = true;
  changed();
  await settle();
  assert.deepEqual(markers["f:typescript"], ["error"]);
});
