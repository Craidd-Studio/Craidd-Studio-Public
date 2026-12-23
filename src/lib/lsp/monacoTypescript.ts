/**
 * Monaco's own TypeScript and JavaScript support (S4-6, S4-7a, S4-7b). Monaco registers its features once per
 * language and cannot switch them per file, so Craidd turns them all off except formatting, and registers the same
 * features again behind `answers`: they speak only for a document that has no language server. Rename is not
 * registered at all: this worker sees open files only, so its renames can leave other files broken.
 * `monaco` and `tsMode` are passed in, so the module needs no Monaco import and tests can run it against fakes.
 */

/** Errors that only mean "this worker cannot see that module or its types"; it sees open files and nothing else.
 * 2688 is the same for `/// <reference types="vite/client" />`. A server's own errors never pass through here. */
export const UNSEEN_MODULE_CODES = [2307, 2688, 2792, 2875, 2347, 2503, 7016, 2882, 2580, 2582, 2591, 2686];

export const FORMATTING_ONLY = {
  completionItems: false, hovers: false, documentSymbols: false, definitions: false, references: false, documentHighlights: false,
  rename: false, diagnostics: false, documentRangeFormattingEdits: true, signatureHelp: false, onTypeFormattingEdits: true,
  codeActions: false, inlayHints: false,
};

/** Current syntax (JSX, ES modules, `.ts` imports): Monaco leaves these unset, which alone makes valid files look broken. */
const COMPILER_OPTIONS = { allowNonTsExtensions: true, allowJs: true, target: 99, jsx: 4, module: 99, moduleResolution: 100,
  allowImportingTsExtensions: true, resolveJsonModule: true };

export const TYPESCRIPT_IDS = ["typescript", "javascript"] as const;
type LanguageId = (typeof TYPESCRIPT_IDS)[number];

type Any = any;
const defaultsOf = (typescript: Any, id: LanguageId) => (id === "typescript" ? typescript.typescriptDefaults : typescript.javascriptDefaults);

/** Call before the first TypeScript or JavaScript model exists. */
export function configureTypescript(typescript: Any): void {
  for (const id of TYPESCRIPT_IDS) {
    const defaults = defaultsOf(typescript, id);
    defaults.setModeConfiguration(FORMATTING_ONLY);
    defaults.setCompilerOptions(COMPILER_OPTIONS);
    defaults.setDiagnosticsOptions({ ...defaults.getDiagnosticsOptions(), diagnosticCodesToIgnore: UNSEEN_MODULE_CODES });
  }
}

export interface FallbackHost {
  /** Whether Monaco speaks for this model now: it has no language server, and none is starting. */
  answers(model: Any): boolean;
  /** Something `answers` depends on may have changed. */
  subscribe(listener: () => void): void;
}

/** Monaco sets a language up just after its first model appears; a request can come first. */
async function whenReady<T>(get: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await get(); }
    catch (error) { if (attempt >= 40) throw error; await new Promise((resolve) => setTimeout(resolve, 50)); }
  }
}

export function registerTypescriptFallback(monaco: Any, tsMode: Any, host: FallbackHost): void {
  for (const id of TYPESCRIPT_IDS) registerFor(monaco, tsMode, host, id);
}

function registerFor(monaco: Any, tsMode: Any, host: FallbackHost, id: LanguageId): void {
  const { languages, editor, typescript } = monaco;
  // The worker formatting uses too, so there is only ever one per language; it starts on the first request.
  const worker = async (...uris: unknown[]) =>
    (await whenReady<Any>(id === "typescript" ? typescript.getTypeScriptWorker : typescript.getJavaScriptWorker))(...uris);
  const libFiles = new tsMode.LibFiles(worker);
  /** `adapter` with `method` answering only when Monaco speaks for the model, before and after the wait. */
  const gated = (adapter: Any, method: string) => {
    const original = adapter[method].bind(adapter);
    adapter[method] = async (model: Any, ...rest: unknown[]) => {
      if (!host.answers(model)) return null;
      const value = await original(model, ...rest);
      return host.answers(model) ? value : null;
    };
    return adapter;
  };
  languages.registerCompletionItemProvider(id, gated(new tsMode.SuggestAdapter(worker), "provideCompletionItems"));
  languages.registerSignatureHelpProvider(id, gated(new tsMode.SignatureHelpAdapter(worker), "provideSignatureHelp"));
  languages.registerHoverProvider(id, gated(new tsMode.QuickInfoAdapter(worker), "provideHover"));
  languages.registerDefinitionProvider(id, gated(new tsMode.DefinitionAdapter(libFiles, worker), "provideDefinition"));
  languages.registerReferenceProvider(id, gated(new tsMode.ReferenceAdapter(libFiles, worker), "provideReferences"));
  languages.registerDocumentSymbolProvider(id, gated(new tsMode.OutlineAdapter(worker), "provideDocumentSymbols"));
  languages.registerDocumentHighlightProvider(id, gated(new tsMode.DocumentHighlightAdapter(worker), "provideDocumentHighlights"));

  // Monaco writes a fix's edits for other files into this one, so only fixes that stay in this file are kept.
  const ownFixes = async (...uris: unknown[]) => {
    const client = await worker(...uris);
    return { getCodeFixesAtPosition: async (file: string, ...rest: unknown[]) =>
      ((await client.getCodeFixesAtPosition(file, ...rest)) ?? []).filter((fix: Any) => fix.changes.every((change: Any) => change.fileName === file)) };
  };
  const fixes = new tsMode.CodeActionAdaptor(ownFixes);
  const provideFixes = fixes.provideCodeActions.bind(fixes);
  fixes.provideCodeActions = async (model: Any, ...rest: unknown[]) => {
    const versionId = model.getVersionId();
    const list = await provideFixes(model, ...rest);
    for (const action of list?.actions ?? []) for (const edit of action.edit?.edits ?? []) edit.versionId = versionId;
    return list;
  };
  languages.registerCodeActionProvider(id, gated(fixes, "provideCodeActions"), { providedCodeActionKinds: ["quickfix"] });

  // Diagnostics: Monaco's adapter follows every model of the language; only its one validation step is gated.
  // Its constructor validates existing models at once, so the gate cannot be a field set afterwards.
  const mine = (model: Any) => !model.isDisposed() && model.getLanguageId() === id;
  const clear = (model: Any) => editor.setModelMarkers(model, id, []);
  class GatedDiagnostics extends tsMode.DiagnosticsAdapter {
    async _doValidate(model: Any): Promise<void> {
      if (!host.answers(model)) return;
      await super._doValidate(model);
      if (!model.isDisposed() && !host.answers(model)) clear(model);
    }
  }
  const diagnostics: Any = new (GatedDiagnostics as Any)(libFiles, defaultsOf(typescript, id), id, worker);
  const spoke = new WeakMap<object, boolean>();
  host.subscribe(() => {
    for (const model of editor.getModels()) {
      if (!mine(model)) continue;
      const answers = host.answers(model);
      if (spoke.get(model) === answers) continue;
      spoke.set(model, answers);
      if (answers) void diagnostics._doValidate(model).catch((error: unknown) => console.warn("[lsp] Monaco's own check failed:", error));
      else clear(model);
    }
  });
}
