/**
 * `textDocument/signatureHelp` ↔ Monaco. Documentation is rendered as untrusted Markdown, as hover is: no command
 * links and no HTML. Parameter labels may be strings or `[start, end]` offsets (Craidd declares `labelOffsetSupport`).
 */

export interface MarkdownString { value: string; isTrusted: false; supportHtml: false }
type Doc = string | MarkdownString | undefined;
export interface MonacoParameter { label: string | [number, number]; documentation?: Doc }
export interface MonacoSignature { label: string; documentation?: Doc; parameters: MonacoParameter[]; activeParameter?: number }
export interface MonacoSignatureHelp { signatures: MonacoSignature[]; activeSignature: number; activeParameter: number }

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

function docOf(value: unknown): Doc {
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  const markup = record(value);
  if (!markup || typeof markup.value !== "string" || markup.value.length === 0) return undefined;
  if (markup.kind === "markdown") return { value: markup.value, isTrusted: false, supportHtml: false };
  return markup.value;
}

function labelOf(value: unknown): string | [number, number] | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length === 2 && value.every((n) => Number.isInteger(n) && n >= 0) && value[0] <= value[1]) return [value[0], value[1]];
  return null;
}

const index = (value: unknown, length: number): number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) < Math.max(length, 1) ? value as number : 0;

/** `null` when there is nothing to show, so Monaco closes the widget. Malformed entries are dropped, never thrown. */
export function signatureHelpToMonaco(value: unknown): MonacoSignatureHelp | null {
  const help = record(value);
  if (!help || !Array.isArray(help.signatures)) return null;
  const signatures: MonacoSignature[] = [];
  for (const raw of help.signatures) {
    const signature = record(raw);
    if (!signature || typeof signature.label !== "string") continue;
    const parameters: MonacoParameter[] = [];
    for (const rawParameter of Array.isArray(signature.parameters) ? signature.parameters : []) {
      const parameter = record(rawParameter);
      const label = parameter ? labelOf(parameter.label) : null;
      if (label === null) continue;
      if (Array.isArray(label) && label[1] > signature.label.length) continue;
      const documentation = docOf(parameter!.documentation);
      parameters.push(documentation === undefined ? { label } : { label, documentation });
    }
    const entry: MonacoSignature = { label: signature.label, parameters };
    const documentation = docOf(signature.documentation);
    if (documentation !== undefined) entry.documentation = documentation;
    if (Number.isInteger(signature.activeParameter)) entry.activeParameter = signature.activeParameter as number;
    signatures.push(entry);
  }
  if (signatures.length === 0) return null;
  const activeSignature = index(help.activeSignature, signatures.length);
  const activeParameter = Number.isInteger(help.activeParameter) && (help.activeParameter as number) >= 0 ? help.activeParameter as number : 0;
  return { signatures, activeSignature, activeParameter };
}

/** Monaco's active help back into LSP form for a re-trigger (`activeSignatureHelp`). */
export function signatureHelpToLsp(help: MonacoSignatureHelp | null | undefined): Record<string, unknown> | null {
  if (!help || !Array.isArray(help.signatures) || help.signatures.length === 0) return null;
  const doc = (value: Doc) => value === undefined ? undefined : typeof value === "string" ? value : { kind: "markdown", value: value.value };
  return {
    signatures: help.signatures.map((s) => ({
      label: s.label,
      ...(s.documentation !== undefined ? { documentation: doc(s.documentation) } : {}),
      parameters: s.parameters.map((p) => ({ label: p.label, ...(p.documentation !== undefined ? { documentation: doc(p.documentation) } : {}) })),
      ...(s.activeParameter !== undefined ? { activeParameter: s.activeParameter } : {}),
    })),
    activeSignature: help.activeSignature,
    activeParameter: help.activeParameter,
  };
}

/** Monaco's trigger kinds (1 invoke, 2 trigger character, 3 content change) are LSP's, value for value. */
export function signatureContextToLsp(context: { triggerKind: number; triggerCharacter?: string; isRetrigger: boolean; activeSignatureHelp?: MonacoSignatureHelp }) {
  const triggerKind = context.triggerKind === 2 || context.triggerKind === 3 ? context.triggerKind : 1;
  return {
    triggerKind,
    triggerCharacter: triggerKind === 2 ? context.triggerCharacter ?? null : null,
    isRetrigger: context.isRetrigger === true,
    active: context.isRetrigger ? signatureHelpToLsp(context.activeSignatureHelp) : null,
  };
}
