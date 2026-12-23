import { toMonacoRange, uriToPath, type LspDiagnostic, type LspRange } from "./protocol.ts";

/**
 * Quick fixes within the current file (S4-7b). A fix is offered only when Craidd can apply all of it: every edit
 * in this document, and no command to run. Monaco then applies it as one undo step, and only to `versionId`.
 */

export interface MonacoFix {
  title: string; kind: "quickfix"; isPreferred?: boolean; diagnostics: unknown[];
  edit: { edits: { resource: unknown; versionId: number; textEdit: { range: ReturnType<typeof toMonacoRange>; text: string } }[] };
}

const before = (a: LspRange["start"], b: LspRange["start"]) => a.line < b.line || (a.line === b.line && a.character < b.character);

/** The diagnostics a request for `range` is about: those that touch it. */
export function diagnosticsAt(items: LspDiagnostic[], range: LspRange): LspDiagnostic[] {
  return items.filter((item) => !before(item.range.end, range.start) && !before(range.end, item.range.start));
}

/** Every edit of a workspace edit when all of them are text edits to `uri`; null otherwise. */
export function editsWithin(edit: any, uri: string): { range: LspRange; newText: string }[] | null {
  const groups: [string, any][] = Array.isArray(edit?.documentChanges)
    ? edit.documentChanges.map((change: any) => [change?.textDocument?.uri ?? "", change?.edits])
    : Object.entries(edit?.changes ?? {});
  const path = uriToPath(uri);
  const out: { range: LspRange; newText: string }[] = [];
  for (const [target, edits] of groups) {
    if (!Array.isArray(edits) || !target.startsWith("file://") || uriToPath(target) !== path) return null;
    for (const e of edits) {
      if (typeof e?.newText !== "string" || !Number.isFinite(e?.range?.start?.line) || !Number.isFinite(e?.range?.end?.line)) return null;
      out.push(e);
    }
  }
  return out.length > 0 ? out : null;
}

export function fixesToMonaco(result: unknown, at: { uri: string; resource: unknown; versionId: number; markers: unknown[] }): MonacoFix[] {
  const fixes: MonacoFix[] = [];
  for (const action of Array.isArray(result) ? result : []) {
    if (typeof action?.title !== "string" || action.command || action.disabled) continue;
    const edits = editsWithin(action.edit, at.uri);
    if (!edits) continue;
    fixes.push({ title: action.title, kind: "quickfix", isPreferred: action.isPreferred === true || undefined, diagnostics: at.markers,
      edit: { edits: edits.map((e) => ({ resource: at.resource, versionId: at.versionId, textEdit: { range: toMonacoRange(e.range), text: e.newText } })) } });
  }
  return fixes;
}
