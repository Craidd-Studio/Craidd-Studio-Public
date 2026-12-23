/**
 * Editor model → store routing (critical buffer-identity repair, 2026-11-16).
 *
 * A change is routed by the identity of the MODEL that changed, never by a file id captured when some editor
 * rendered. A model belongs to the tab whose path it was created for; a change to a model whose tab is read-only is
 * reverted, whichever editor made it (an embedded peek preview included); anything programmatic that leaves the
 * model equal to the store is an echo and writes nothing.
 */

export interface TabLike { fileId: string; content: string; readOnly?: boolean }
export interface ModelLike {
  uri: { toString(): string }; getValue(): string; setValue(value: string): void; isDisposed(): boolean;
  /** Monaco's undoable full replacement; `setValue` is the fallback. */
  getFullModelRange?(): unknown;
  pushEditOperations?(before: null, edits: { range: unknown; text: string }[], after: () => null): unknown;
}

export interface RoutingDeps {
  tabs(): TabLike[];
  /** The model uri string a tab's path produces (Monaco's `Uri.parse(path).toString()`). */
  uriOf(fileId: string): string;
  /** The store's content update for an editable tab. */
  update(fileId: string, content: string): void;
  /** Calls `listener` with the file ids whose stored content changed. */
  subscribe?(listener: (changed: string[]) => void): () => void;
}

export type Routed = "ignored" | "echo" | "stored" | "reverted";

const reverting = new WeakSet<object>();

export function routeModelChange(model: ModelLike, deps: RoutingDeps): Routed {
  if (model.isDisposed() || reverting.has(model)) return "ignored";
  const key = model.uri.toString();
  const tab = deps.tabs().find((candidate) => deps.uriOf(candidate.fileId) === key);
  if (!tab) return "ignored"; // a model no tab owns (a scratch or widget model): nothing to route
  const text = model.getValue();
  if (text === tab.content) return "echo";
  if (tab.readOnly) {
    // A read-only tab's model must always equal its stored content. setValue also drops the undo history the edit
    // recorded, so nothing is left for an Undo to replay; the listener sees its own echo and ignores it.
    reverting.add(model);
    try { model.setValue(tab.content); } finally { reverting.delete(model); }
    return "reverted";
  }
  deps.update(tab.fileId, text);
  return "stored";
}

/**
 * Store → model. An editable tab's stored content that differs from its model came from outside the model (a reload
 * from disk): typing cannot cause it, because a model's own change reaches the store synchronously above. The new
 * text is applied as one undoable edit, so every change listener (the language server's didChange included) sees it
 * as it sees any edit, and for a background tab too, not only once its editor shows it. Read-only tabs are left to
 * the revert above.
 */
export function followStore(models: ModelLike[], deps: RoutingDeps, changed: string[]): number {
  let applied = 0;
  const keys = new Set(changed.map((fileId) => deps.uriOf(fileId)));
  for (const model of models) {
    const key = model.uri.toString();
    if (!keys.has(key) || model.isDisposed()) continue;
    const tab = deps.tabs().find((candidate) => deps.uriOf(candidate.fileId) === key);
    if (!tab || tab.readOnly || model.getValue() === tab.content) continue;
    if (model.pushEditOperations && model.getFullModelRange) {
      model.pushEditOperations(null, [{ range: model.getFullModelRange(), text: tab.content }], () => null);
    } else {
      model.setValue(tab.content);
    }
    applied += 1;
  }
  return applied;
}

/** The disposable surface of a Monaco editor that `markEmbeddedReadOnly` needs. */
export interface EditorLike { updateOptions(options: Record<string, unknown>): void }
export interface MonacoLike {
  editor: {
    getModels(): ModelLike[] & { onDidChangeContent?: never }[];
    onDidCreateModel(listener: (model: any) => void): { dispose(): void };
    onDidCreateEditor(listener: (editor: any) => void): { dispose(): void };
  };
}

const craiddEditors = new WeakSet<object>();
/** Craidd's own main and side editors register themselves; every other editor is an embedded widget. */
export function markCraiddEditor(editor: EditorLike, readOnly = false): void {
  craiddEditors.add(editor);
  // React's onMount can run after the create-editor microtask protected this
  // instance as an unregistered preview. Restore the owning tab's actual mode.
  editor.updateOptions({ readOnly });
}

let attached: WeakSet<object> | null = null;

/**
 * Once per Monaco: route every model's changes (existing and future) through `routeModelChange`, and make every
 * editor Craidd did not create (the References / Peek preview and other embedded widgets) read-only. Editors are
 * created before their creator can register them, so the check runs a microtask later.
 * A later markCraiddEditor restores the explicit owning-tab mode after React mounts it.
 */
export function attachEditorSync(monaco: MonacoLike, deps: RoutingDeps, readOnlyMessage = "Read-only preview"): void {
  attached ??= new WeakSet();
  if (attached.has(monaco)) return;
  attached.add(monaco);
  const watch = (model: any) => { model.onDidChangeContent(() => { routeModelChange(model, deps); }); };
  monaco.editor.getModels().forEach(watch);
  monaco.editor.onDidCreateModel(watch);
  deps.subscribe?.((changed) => { followStore(monaco.editor.getModels(), deps, changed); });
  monaco.editor.onDidCreateEditor((editor: EditorLike) => {
    queueMicrotask(() => {
      if (craiddEditors.has(editor)) return;
      editor.updateOptions({ readOnly: true, readOnlyMessage: { value: readOnlyMessage } });
    });
  });
}
