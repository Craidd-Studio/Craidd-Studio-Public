import { create } from "zustand";
import type { LspProblem } from "../lib/lsp/diagnostics";
import type { StatusRecord } from "../lib/lsp/protocol";

/**
 * The session runs without the project information it needs (clangd with no compilation database), so its
 * diagnostics are guesses. From the attach reply; shown on the chip, in Problems and on each marker's source.
 */
export interface Provisional { missing: string; consequence: string; fix: string }

/** What the language server is doing for one session, as the status chip shows it. */
export interface LspSessionView {
  generation: number;
  status: StatusRecord;
  server: string;
  version: string;
  root: string;
  notes: string[];
  /** Live work-done progress titles (indexing, cargo check, …). */
  progress: Record<string, string>;
  /** Set when consecutive pulls fail; cleared by the next accepted report. */
  pullDegraded: string | null;
  /** Present when this session's diagnostics are provisional (IDE run N1). */
  provisional?: Provisional | null;
}

/** The attach reply's part of a session view; only the reply carries these. */
export interface SessionDescription {
  generation: number;
  server: string;
  version: string;
  root: string;
  notes: string[];
  status: StatusRecord;
  provisional?: Provisional | null;
}

/**
 * A status for `generation`. The Channel's first batch can arrive before the
 * attach reply, so this may create a view that has no description yet.
 */
export function viewWithStatus(current: LspSessionView | undefined, generation: number, status: StatusRecord): LspSessionView {
  return { progress: {}, pullDegraded: null, ...current, generation, status } as LspSessionView;
}

/**
 * The attach reply. Its description is always written; its status, and the
 * progress and degradation fields, only when the view has none, so a newer
 * status from the Channel is never replaced by the reply's older one.
 */
export function viewWithAttach(current: LspSessionView | undefined, reply: SessionDescription): LspSessionView {
  return {
    ...current, generation: reply.generation, server: reply.server, version: reply.version, root: reply.root, notes: reply.notes,
    provisional: reply.provisional ?? null,
    status: current?.status ?? reply.status, progress: current?.progress ?? {}, pullDegraded: current?.pullDegraded ?? null,
  };
}

/** Why the active document has, or does not have, a language server. */
export type LspDocInfo =
  | { kind: "none" }
  | { kind: "waiting" }
  | { kind: "notRouted"; reason: string }
  | { kind: "unavailable"; reason: string }
  /** Opened through a symlink whose real file is not project-owned: the reason is shown (decision 52, Option A). */
  | { kind: "symlinked"; reason: string }
  | { kind: "bound"; session: number; alias: string | null; state: string }
  /** A read-only navigation tab whose originating session ended: open, unbound, no intelligence (decision 51). */
  | { kind: "ended"; session: number };

/** A read-only tab opened by navigation: bound only by navigation from a live session, never by routing. */
export function isNavigationOnly(tabs: { fileId: string; readOnly?: boolean }[], fileId: string): boolean {
  return tabs.find((tab) => tab.fileId === fileId)?.readOnly === true;
}

/**
 * Decision 51: when a session ends, each of its read-only tabs stays open but unbound and says so. Other
 * documents keep the existing behaviour (they relaunch through the normal routing).
 */
export function endedDocs(affected: string[], tabs: { fileId: string; readOnly?: boolean }[], session: number): Record<string, LspDocInfo> {
  const out: Record<string, LspDocInfo> = {};
  for (const fileId of affected) if (tabs.find((tab) => tab.fileId === fileId)?.readOnly) out[fileId] = { kind: "ended", session };
  return out;
}

export interface LspOutputLine { session: number; text: string; severity: number }

/** ◇ Lines kept for the Output source; the backend ring stays authoritative. */
export const OUTPUT_LINES = 2000;

interface LspState {
  enabled: boolean;
  /** Startup has settled whether language servers are used at all. */
  decided: boolean;
  sessions: Record<number, LspSessionView>;
  docs: Record<string, LspDocInfo>;
  problems: LspProblem[];
  evictedFiles: number;
  notRetained: number;
  /** Open documents whose pull result is still unknown (not yet ready, or not yet pulled). */
  pullUnknown: number;
  output: LspOutputLine[];
  droppedLogs: number;
}

export const useLsp = create<LspState>(() => ({
  enabled: false, decided: false, sessions: {}, docs: {}, problems: [], evictedFiles: 0, notRetained: 0, pullUnknown: 0, output: [], droppedLogs: 0,
}));

export function appendLspOutput(lines: LspOutputLine[], droppedLogs?: number): void {
  if (lines.length === 0 && droppedLogs === undefined) return;
  useLsp.setState((state) => ({
    output: [...state.output, ...lines].slice(-OUTPUT_LINES),
    droppedLogs: droppedLogs ?? state.droppedLogs,
  }));
}

/**
 * Whether Monaco's own TypeScript support speaks for a document (design Stage 4, "Monaco's built-in TypeScript
 * support"): only when it has no server and none is on its way, so results never come from two sources or change
 * source midway. `tab` is null for a model that belongs to no tab, such as a diff.
 */
export function monacoAnswers(state: Pick<LspState, "enabled" | "decided" | "docs" | "sessions">, tab: { fileId: string; besideOnly: boolean } | null, solution: boolean): boolean {
  if (!tab) return true;
  if (!state.decided) return false;
  if (!state.enabled || !solution) return true;
  const info = state.docs[tab.fileId];
  // Not attached yet: it will be when it is next active, except a file open only in the side editor, which never is.
  if (!info) return tab.besideOnly;
  if (info.kind === "waiting") return false;
  if (info.kind !== "bound") return true;
  const phase = state.sessions[info.session]?.status.phase;
  return phase === "exited" || phase === "crashed" || phase === "failed";
}

/** Monaco can still help, within open files, when this document's server cannot. */
export const hasMonacoFallback = (fileId: string): boolean => /\.[cm]?[jt]sx?$/i.test(fileId);

/** The status chip's states, in the words the UI uses. */
export type ChipState = "notFound" | "starting" | "indexing" | "ready" | "unresponsive" | "crashed" | "failed" | "stopped";

export function chipState(view: LspSessionView): ChipState {
  const { phase, unresponsive } = view.status;
  if (phase === "crashed") return "crashed";
  if (phase === "failed") return "failed";
  if (phase === "exited" || phase === "shuttingDown") return "stopped";
  if (phase === "spawning" || phase === "initializing") return "starting";
  if (unresponsive) return "unresponsive";
  if (Object.keys(view.progress).length > 0 || (view.status.workspaceReady === false && !view.status.readyFallback)) return "indexing";
  return "ready";
}

/** The server's own name (from `serverInfo`), else the binary's file name; never hardcoded. */
export function serverName(view: LspSessionView): string {
  // `server` is absent until the attach reply is merged (see `viewWithStatus`).
  return view.status.caps?.serverName ?? (view.server?.split("/").pop() || "language server");
}

/**
 * Whether the chip offers ↻ Restart (decision 38: recovery is the manual restart).
 * It does once the session ended or went unresponsive, and also while a live
 * session's own health is "error" (for example a broken workspace root) or a
 * file-watcher failure is recorded (decision 28: Restart clears it).
 * Generic health "warning" keeps the bar quiet.
 */
export function restartOffered(state: ChipState, health: string | undefined | null, watcherWarning?: string | null, provisional?: Provisional | null): boolean {
  // A provisional session is fixed outside the server (export the database, build) and then needs a restart to pick it up.
  return state === "crashed" || state === "failed" || state === "stopped" || state === "unresponsive" || health === "error" || Boolean(watcherWarning)
    || Boolean(provisional);
}

/** The label a provisional session's diagnostics carry, in markers and in Problems: never shown as authoritative. */
export function provisionalSource(source: string | undefined | null): string {
  return `${source || "language server"} · provisional`;
}

/** The live sessions whose diagnostics are provisional, for the Problems notice; one entry per session. */
export function provisionalNotices(sessions: Record<number, LspSessionView>): { generation: number; name: string; provisional: Provisional }[] {
  return Object.values(sessions).filter((view) => view.provisional && !["exited", "crashed", "failed", "shuttingDown"].includes(view.status.phase))
    .map((view) => ({ generation: view.generation, name: serverName(view), provisional: view.provisional! }));
}

/** One line naming what is missing, what it means and how to fix it. */
export function provisionalText(provisional: Provisional): string {
  return `Missing ${provisional.missing}: ${provisional.consequence}. To fix: ${provisional.fix}.`;
}

export function chipLabel(state: ChipState, name: string): string {
  return state === "ready" ? name : state === "notFound" ? `${name} not found` : `${name}: ${state}`;
}
