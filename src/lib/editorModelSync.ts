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
  getPositionAt?(offset: number): PositionLike;
  getOffsetAt?(position: PositionLike): number;
  pushEOL?(eol: 0 | 1): void;
  pushEditOperations?(before: null, edits: { range: unknown; text: string }[], after: () => null): unknown;
}

export interface PositionLike { lineNumber: number; column: number }
export interface SelectionLike { selectionStartLineNumber: number; selectionStartColumn: number; positionLineNumber: number; positionColumn: number }
/** An editor that may be showing a model a reload changes. */
export interface ViewLike {
  getModel(): unknown; getSelections(): SelectionLike[] | null; setSelections(selections: SelectionLike[]): void;
  getScrollTop(): number; setScrollTop(top: number): void;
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

/** Models being changed from the store: their change events are not the user's. */
const applying = new WeakSet<object>();

export function routeModelChange(model: ModelLike, deps: RoutingDeps): Routed {
  if (model.isDisposed() || applying.has(model)) return "ignored";
  const key = model.uri.toString();
  const tab = deps.tabs().find((candidate) => deps.uriOf(candidate.fileId) === key);
  if (!tab) return "ignored"; // a model no tab owns (a scratch or widget model): nothing to route
  const text = model.getValue();
  if (text === tab.content) return "echo";
  if (tab.readOnly) {
    // A read-only tab's model must always equal its stored content. setValue also drops the undo history the edit
    // recorded, so nothing is left for an Undo to replay; the listener sees its own echo and ignores it.
    applying.add(model);
    try { model.setValue(tab.content); } finally { applying.delete(model); }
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
export function followStore(models: ModelLike[], deps: RoutingDeps, changed: string[], editors: readonly ViewLike[] = []): number {
  let applied = 0;
  const keys = new Set(changed.map((fileId) => deps.uriOf(fileId)));
  for (const model of models) {
    const key = model.uri.toString();
    if (!keys.has(key) || model.isDisposed()) continue;
    const tab = deps.tabs().find((candidate) => deps.uriOf(candidate.fileId) === key);
    if (!tab || tab.readOnly || model.getValue() === tab.content) continue;
    if (model.pushEditOperations && model.getPositionAt && model.getOffsetAt) {
      replaceChangedLines(model, tab.content, editors.filter((view) => view.getModel() === model));
      routeModelChange(model, deps); // an echo, unless the file mixes line endings, which a model cannot hold
    } else if (model.pushEditOperations && model.getFullModelRange) {
      model.pushEditOperations(null, [{ range: model.getFullModelRange(), text: tab.content }], () => null);
    } else {
      model.setValue(tab.content);
    }
    applied += 1;
  }
  return applied;
}

/** The part of `before` (as offsets) that differs from `after`, in whole lines, and what replaces it. */
export function changedLines(before: string, after: string): { start: number; end: number; text: string } {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start += 1;
  while (start > 0 && before[start - 1] !== "\n") start -= 1;
  let same = 0;
  while (same < shorter - start && before[before.length - 1 - same] === after[after.length - 1 - same]) same += 1;
  // The kept end has to begin at a line's start in both texts.
  const lineStart = (text: string) => same === text.length || text[text.length - same - 1] === "\n";
  if (!lineStart(before) || !lineStart(after)) {
    const line = before.indexOf("\n", before.length - same);
    same = line < 0 ? 0 : before.length - line - 1;
  }
  return { start, end: before.length - same, text: after.slice(start, after.length - same) };
}

/** One undoable edit that leaves the views where they were: only the lines that differ are replaced. */
function replaceChangedLines(model: ModelLike, content: string, views: ViewLike[]): void {
  applying.add(model);
  try {
    const kept = views.map((view) => ({ view, top: view.getScrollTop(), selections: view.getSelections() ?? [] }));
    const breaks = content.split("\n").length - 1;
    if (breaks > 0) {
      const eol = content.split("\r\n").length - 1 > breaks / 2 ? "\r\n" : "\n";
      if (model.getValue().includes("\n") && model.getValue().includes("\r\n") !== (eol === "\r\n")) model.pushEOL?.(eol === "\r\n" ? 1 : 0);
    }
    const before = model.getValue();
    const { start, end, text } = changedLines(before, content);
    // A cursor in the replaced lines would be pushed to their end: it keeps its line and column instead.
    const inside = (lineNumber: number, column: number) => {
      const offset = model.getOffsetAt!({ lineNumber, column });
      return offset >= start && (offset < end || end === before.length);
    };
    const restore = kept.map(({ selections }) => selections.map((s) =>
      inside(s.selectionStartLineNumber, s.selectionStartColumn) || inside(s.positionLineNumber, s.positionColumn)));
    if (start !== end || text) {
      const from = model.getPositionAt!(start), to = model.getPositionAt!(end);
      model.pushEditOperations!(null, [{ range: { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column }, text }], () => null);
    }
    kept.forEach(({ view, top, selections }, at) => {
      if (restore[at].some(Boolean)) {
        const moved = view.getSelections() ?? [];
        view.setSelections(selections.map((s, i) => (restore[at][i] ? s : moved[i] ?? s)));
      }
      if (view.getScrollTop() !== top) view.setScrollTop(top);
    });
  } finally { applying.delete(model); }
}

/** The disposable surface of a Monaco editor that `markEmbeddedReadOnly` needs. */
export interface EditorLike { updateOptions(options: Record<string, unknown>): void }
export interface MonacoLike {
  editor: {
    getEditors?(): readonly ViewLike[];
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
  deps.subscribe?.((changed) => { followStore(monaco.editor.getModels(), deps, changed, monaco.editor.getEditors?.() ?? []); });
  monaco.editor.onDidCreateEditor((editor: EditorLike) => {
    queueMicrotask(() => {
      if (craiddEditors.has(editor)) return;
      editor.updateOptions({ readOnly: true, readOnlyMessage: { value: readOnlyMessage } });
    });
  });
}
