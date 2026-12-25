import { ProviderRequests, type ProviderReply } from "./requests.ts";
import { ProviderRegistrations, providerAvailable, signatureCharacters, triggerCharacters, withNotice } from "./providers.ts";
import { signatureContextToLsp, signatureHelpToMonaco, type MonacoSignatureHelp } from "./signatureHelp.ts";
import { buildSlots } from "./buildSlots.ts";
import { moved, type LaunchReason } from "./launch";
import { ACCEPT_COMMAND, guardMultiCursor, hasSeveralCursors, registerAcceptCommand, type Entry } from "./completionAccept.ts";
import { contextToLsp, listToMonaco, type LspItem } from "./completion.ts";
import { diagnosticsAt, fixesToMonaco } from "./codeActions.ts";
import { isName, type RenameHost, type RenamePlan } from "./rename.ts";
import { useRename } from "../../store/renameStore";
import { hoverToMonaco } from "./hover.ts";
import { symbolsToMonaco } from "./symbols.ts";
import { locationsToTargets, openTarget, referencesToTargets, type NavigationDeps, type Selection, type Target } from "./navigation.ts";
import type { Monaco } from "@monaco-editor/react";
import type { editor, languages, Position, CancellationToken, Uri, IRange, IPosition } from "monaco-editor";
import { Channel, invoke } from "@tauri-apps/api/core";
import { isFileTab } from "../../types/project";
import { useSolution } from "../../store/solutionStore";
import { useSplit } from "../../store/splitStore";
import { appendLspOutput, endedDocs, isNavigationOnly, monacoAnswers, provisionalSource, serverName, useLsp, viewWithAttach, viewWithStatus, type LspSessionView, type Provisional } from "../../store/lspStore";
import { LANGUAGES, monacoLanguageForFilename } from "../languages";
import { resolveSpec, useBuild } from "../../store/buildStore";
import { DocumentTracker, type Binding, type DocTransport } from "./documents";
import { describedMessage, DiagnosticsModel, gateOpen, noteApplies, type DiagnosticNote, isAuthoritative, type Attribution, type Route } from "./diagnostics";
import { gateOpened, PullScheduler, type PullReply, type PullReport } from "./pulls";
import { fileUri, isTerminal, uriToPath, toMonacoRange, toLspPosition, type Batch, type ContentChange, type DocView, type LspDiagnostic, type NegotiatedCaps, type StatusRecord } from "./protocol";
import { metrics } from "./metrics";
import { LaunchGate } from "./launch";

/**
 * Wires Monaco models, the solution store and the backend together
 * (design: "Architecture"). Registration follows the tab and observes the
 * model; views are never consulted. Nothing here starts a server before
 * startup and session restore have finished.
 */

/** Extensions some adapter treats as documents; a cheap pre-filter, routing still decides. Stage 2 adds the `cpp`
 * project language's extensions (clangd), Stage 4 TypeScript's and JavaScript's. */
const DOCUMENT_EXTENSIONS = ["rs", "cpp", "cc", "cxx", "c", "h", "hpp", "hxx", "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
/**
 * Monaco language ids providers are registered on: every Craidd language id, plus the lexer id of each document
 * extension (`.c` and `.h` models are Monaco's `c`, not `cpp`). Providers check the model's session at call time.
 */
const MONACO_IDS = [...new Set([...LANGUAGES.map((l) => l.id), ...DOCUMENT_EXTENSIONS.map((ext) => monacoLanguageForFilename(`x.${ext}`))])];
/** The Monaco language a tab's model uses, for the registrations Monaco fixes per language (trigger characters). */
const monacoIdOf = (fileId: string) => useSolution.getState().tabs.filter(isFileTab).find((t) => t.fileId === fileId)?.monacoLanguage ?? monacoLanguageForFilename(fileId);

/** Each C/C++ project's selected CMake slot (S2-12); the backend validates containment. */
function selectedBuildSlots() {
  const { solution, rootPath, clnPath } = useSolution.getState();
  if (!solution || !rootPath) return [];
  const { mainChoices, selectedProfileName } = useBuild.getState();
  try { return buildSlots(solution, mainChoices.build, (config) => resolveSpec(config, rootPath, solution, selectedProfileName, clnPath)); }
  catch (error) { console.warn("[lsp] build slots unavailable:", error); return []; }
}
/** ◇ The deferred launch's maximum wait for idle time (design: "Launch trigger"). */
export const LAUNCH_MAX_WAIT_MS = 1500;
/** ◇ Longest F2 waits for the file to reach its server. */
const RENAME_WAIT_MS = 5000;

interface AttachRouted {
  kind: "routed"; session: number; uri: string; canonical: string; languageId: string; projectId: string; projectName: string;
  launched: boolean; server: string; version: string; root: string; notes: string[]; status: StatusRecord;
  /** Unowned only because of a symlink; registered by its owned canonical path (decision 52). */
  viaSymlink?: boolean;
  /** Absent from a backend before the IDE-run fixes. */
  provisional?: Provisional | null;
  /** Sessions this attach retired because the project's server configuration changed (IDE run N9). */
  superseded?: number[];
  /** Completion items whose `data` has this key take the owned accept; null or absent: every item with `data`. */
  ownedAcceptKey?: string | null;
  diagnosticNotes?: DiagnosticNote[];
}
type AttachReply = AttachRouted | { kind: "notRouted" | "skipped" | "unavailable" | "symlinked"; reason: string } | { kind: "disabled" };

let monacoRef: Monaco | null = null;
let solutionKey: string | null = null;
const lastStatus = new Map<number, StatusRecord>();
const schedulers = new Map<number, PullScheduler>();
const awaitingReady = new Map<number, Set<string>>();
const diagnostics = new DiagnosticsModel();
/** What a session's adapter declared in its attach reply. */
const declared = new Map<number, { ownedAcceptKey: string | null; notes: DiagnosticNote[] }>();
/** Sessions whose project files changed: resolved again when one of their documents is next active. */
const stale = new Set<number>();

const transport: DocTransport = {
  open: (session, uri, languageId, text) => invoke<DocView>("lsp_open", { session, uri, languageId, text }),
  change: (session, uri, epoch, changes: ContentChange[]) => invoke<DocView>("lsp_change", { session, uri, epoch, changes }),
  markDesynced: (session, uri, reason) => invoke<DocView>("lsp_mark_desynced", { session, uri, reason }),
  resync: (session, uri, text) => invoke<DocView>("lsp_resync", { session, uri, text }),
  save: (session, uri, text) => invoke<DocView>("lsp_save", { session, uri, text }),
  close: (session, uri) => invoke<void>("lsp_close", { session, uri }),
};

function modelFor(fileId: string): editor.ITextModel | null {
  const monaco = monacoRef;
  if (!monaco) return null;
  const model = monaco.editor.getModel(monaco.Uri.parse(fileId));
  return model && !model.isDisposed() ? model : null;
}

/**
 * The live model for a document uri, whether or not a tab still maps to it. Markers mirror the diagnostics store per
 * uri, so they must reach a model that has lost its tab: Save As moves the tab to the new path but leaves the old
 * path's model alive (the editor keeps models by path), and a closed tab's model is reused when the file reopens.
 * Looking the model up only through a tab left the old model with markers the store no longer had (IDE run N3).
 */
function modelForUri(uri: string): editor.ITextModel | null {
  const tab = useSolution.getState().tabs.filter(isFileTab).find((t) => fileUri(t.fileId) === uri);
  if (tab) return modelFor(tab.fileId);
  return uri.startsWith("file://") ? modelFor(uriToPath(uri)) : null;
}

/** The tab a model belongs to; a model with no tab (a diff, say) is never registered. */
function fileIdOf(model: editor.ITextModel): string | null {
  const monaco = monacoRef;
  if (!monaco) return null;
  const key = model.uri.toString();
  return useSolution.getState().tabs.filter(isFileTab).find((tab) => monaco.Uri.parse(tab.fileId).toString() === key)?.fileId ?? null;
}

const tracker = new DocumentTracker(transport, modelFor, {
  opened: (fileId, binding) => { refreshDocInfo(fileId); pullFor(binding.session, fileId, "open"); publishUnknown(); },
  edited: (fileId, binding) => schedulers.get(binding.session)?.edited(fileId),
  resynced: (fileId, binding) => { refreshDocInfo(fileId); schedulers.get(binding.session)?.resynced(fileId); },
  saved: (fileId, binding) => schedulers.get(binding.session)?.saved(fileId),
  closed: (fileId, binding) => {
    schedulers.get(binding.session)?.closed(fileId);
    awaitingReady.get(binding.session)?.delete(fileId);
    queueDiagnostics(binding.session, binding.uri, "pull", null);
  },
  failed: (fileId, error) => console.warn("[lsp] document operation failed:", fileId, error),
});

function pullFor(session: number, fileId: string, why: "open"): void {
  const status = lastStatus.get(session);
  if (status?.workspaceReady === false) { awaitingReady.get(session)?.add(fileId) ?? awaitingReady.set(session, new Set([fileId])); return; }
  if (why === "open") schedulers.get(session)?.opened(fileId);
}

function activeFiles(): string[] {
  const active = useSolution.getState().activeFileId;
  const side = useSplit.getState().sideFileId;
  return [...new Set([active, side].filter((f): f is string => Boolean(f)))];
}

// ---- Diagnostics: one store write per frame, markers only for changed open models ----

type Pending = { session: number; uri: string; route: Route; items: LspDiagnostic[] | null; authoritative: boolean };
const pendingDiagnostics = new Map<string, Pending>();
let frameQueued = false;

function queueDiagnostics(session: number, uri: string, route: Route, items: LspDiagnostic[] | null, authoritative = true): void {
  pendingDiagnostics.set(`${session}\u0000${route}\u0000${uri}`, { session, uri, route, items, authoritative });
  metrics.arrival(route);
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(flushDiagnostics);
}

const languageTable = () => Object.fromEntries(LANGUAGES.map((l) => [l.id, { extensions: [...l.extensions, ...l.interopExtensions], wellKnown: l.wellKnownFiles }]));

/** Attributions resolved by the backend's ownership resolver, per uri, for the current solution. */
const attributions = new Map<string, Attribution>();
const resolving = new Set<string>();
let attributedFor: unknown = null;

function tabBinding(uri: string): Binding | null {
  const fileId = useSolution.getState().tabs.filter(isFileTab).find((tab) => fileUri(tab.fileId) === uri)?.fileId;
  return fileId ? tracker.binding(fileId) : null;
}

/** Open documents carry their routed project; every other file asks the single resolver. Never guessed from folders. */
function attributionOf(uri: string): Attribution | null {
  const solution = useSolution.getState().solution;
  if (solution !== attributedFor) { attributions.clear(); attributedFor = solution; }
  const binding = tabBinding(uri);
  if (binding) return { projectId: binding.projectId, projectName: binding.projectName };
  return attributions.get(uri) ?? null;
}

function resolveAttributions(): void {
  const solution = useSolution.getState().solution;
  if (!solution) return;
  const missing = diagnostics.uris().filter((uri) => !tabBinding(uri) && !attributions.has(uri) && !resolving.has(uri));
  if (missing.length === 0) return;
  for (const uri of missing) resolving.add(uri);
  void invoke<{ projectId: string | null; projectName: string | null; ambiguous: string[] }[]>("lsp_attribute",
    { paths: missing.map(uriToPath), solution, languages: languageTable() })
    .then((list) => {
      if (useSolution.getState().solution !== solution) return;
      list.forEach((who, index) => attributions.set(missing[index], who));
      publishProblems();
    })
    .catch((error) => console.warn("[lsp] attribution failed:", error))
    .finally(() => { for (const uri of missing) resolving.delete(uri); });
}

function isOpenUri(uri: string): boolean {
  return useSolution.getState().tabs.filter(isFileTab).some((tab) => fileUri(tab.fileId) === uri && modelFor(tab.fileId) !== null);
}

function flushDiagnostics(): void {
  frameQueued = false;
  const changed: Pending[] = [];
  for (const update of pendingDiagnostics.values()) {
    const knownBefore = diagnostics.isKnown(update.session, update.uri);
    const wrote = update.items === null
      ? diagnostics.clearPull(update.session, update.uri)
      : diagnostics.apply(update.session, update.uri, update.route, update.items, isOpenUri);
    if (update.route === "pull" && update.items !== null) {
      if (update.authoritative) diagnostics.markKnown(update.session, update.uri);
      else diagnostics.clearKnown(update.session, update.uri);
    }
    if (wrote) { changed.push(update); metrics.storeWrite(update.route); }
    else if (knownBefore !== diagnostics.isKnown(update.session, update.uri)) publishUnknown();
  }
  pendingDiagnostics.clear();
  if (changed.length === 0) return;
  publishProblems();
  for (const update of changed) setMarkers(update.session, update.uri, update.route);
  for (const session of new Set(changed.map((update) => update.session))) chipNotes(session);
}

/** Open, registered documents of pull-enabled sessions without an accepted pull report yet. */
function unknownCount(): number {
  let unknown = 0;
  for (const session of schedulers.keys()) {
    for (const fileId of tracker.openDocs(session)) if (!diagnostics.isKnown(session, tracker.binding(fileId)!.uri)) unknown++;
  }
  return unknown;
}

function publishUnknown(): void {
  const pullUnknown = unknownCount();
  if (useLsp.getState().pullUnknown !== pullUnknown) useLsp.setState({ pullUnknown });
}

function publishProblems(): void {
  metrics.frameWrite();
  useLsp.setState({ problems: diagnostics.problems(attributionOf, messageOf), evictedFiles: diagnostics.evictedFiles(), notRetained: diagnostics.notRetained(),
    pullUnknown: unknownCount() });
  metrics.stored(diagnostics.storedCount("push"), diagnostics.storedCount("pull"));
  resolveAttributions();
}

const messageOf = (session: number, item: LspDiagnostic) => describedMessage(declared.get(session)?.notes, item);

/** The chip says what a declared diagnostic means for as long as the server reports it. */
function chipNotes(session: number): void {
  for (const note of declared.get(session)?.notes ?? []) {
    if (note.chip) sessionNotice(session, note.chip, diagnostics.some(session, (item) => noteApplies(note, item)) ? note.chip : null, false);
  }
}

const MARKER_SEVERITY = [8, 8, 4, 2, 1];

function setMarkers(session: number, uri: string, route: Route): void {
  const monaco = monacoRef;
  const model = modelForUri(uri);
  if (!monaco || !model) return;
  metrics.markerCall();
  // IDE run N1: a provisional session's markers say so in their source; severity is the server's, unchanged.
  const provisional = Boolean(useLsp.getState().sessions[session]?.provisional);
  monaco.editor.setModelMarkers(model, `lsp:${session}:${route}`, diagnostics.get(session, uri, route).map((item) => ({
    ...toMonacoRange(item.range),
    severity: MARKER_SEVERITY[item.severity ?? 1] ?? 8,
    message: messageOf(session, item),
    source: provisional ? provisionalSource(item.source) : item.source,
    code: typeof item.code === "object" ? String(item.code.value) : item.code === undefined ? undefined : String(item.code),
    tags: item.tags?.filter((t) => t === 1 || t === 2),
    relatedInformation: item.relatedInformation?.map((r) => ({ resource: monaco.Uri.parse(r.location.uri), message: r.message, ...toMonacoRange(r.location.range) })),
  })));
}

/** A recreated model gets its markers back from the store. */
function restoreMarkers(fileId: string): void {
  const binding = tracker.binding(fileId);
  const uri = fileUri(fileId);
  for (const session of binding ? [binding.session] : [...lastStatus.keys()]) {
    setMarkers(session, uri, "push");
    setMarkers(session, uri, "pull");
  }
}

/** Read-only tabs of an ended session say so; every other affected document is refreshed as before. */
function markEnded(affected: string[], generation: number): void {
  const ended = endedDocs(affected, useSolution.getState().tabs.filter(isFileTab), generation);
  if (Object.keys(ended).length > 0) useLsp.setState((state) => ({ docs: { ...state.docs, ...ended } }));
  for (const fileId of affected) if (!(fileId in ended)) refreshDocInfo(fileId);
}

function clearSessionDiagnostics(session: number): void {
  const monaco = monacoRef;
  const uris = diagnostics.clearSession(session);
  publishProblems();
  if (!monaco) return;
  for (const uri of uris) {
    const model = modelForUri(uri);
    if (model) for (const route of ["push", "pull"]) monaco.editor.setModelMarkers(model, `lsp:${session}:${route}`, []);
  }
}

// ---- Sessions ----

function updateSession(generation: number, patch: Partial<LspSessionView>): void {
  useLsp.setState((state) => {
    const current = state.sessions[generation];
    if (!current) return state;
    return { sessions: { ...state.sessions, [generation]: { ...current, ...patch } } };
  });
}

function onStatus(generation: number, status: StatusRecord): void {
  const previous = lastStatus.get(generation);
  lastStatus.set(generation, status);
  useLsp.setState((state) => ({ sessions: { ...state.sessions, [generation]: viewWithStatus(state.sessions[generation], generation, status) } }));
  if (isTerminal(status.phase)) {
    if (previous && isTerminal(previous.phase)) return;
    schedulers.get(generation)?.stop();
    schedulers.delete(generation);
    awaitingReady.delete(generation);
    markEnded(tracker.sessionEnded(generation), generation);
    clearSessionDiagnostics(generation);
    stale.delete(generation);
    return;
  }
  if (status.phase === "ready" && status.caps) {
    if (!schedulers.has(generation) && status.caps.pull) {
      schedulers.set(generation, new PullScheduler(generation, status.caps.pull.interFileDependencies, pullTransport, pullHost(generation)));
    }
    if (previous?.phase !== "ready") for (const fileId of activeFiles()) void activateBound(fileId);
  }
  const scheduler = schedulers.get(generation);
  if (previous && status.refresh !== previous.refresh) scheduler?.refresh();
  if (previous && (status.projectChanged ?? 0) !== (previous.projectChanged ?? 0)) { stale.add(generation); revalidateActive(); }
  if (previous && status.writerRoom !== previous.writerRoom) {
    void tracker.retryResyncs(useSolution.getState().activeFileId);
    scheduler?.writerRoom();
    for (const fileId of tracker.pendingBound(generation)) if (activeFiles().includes(fileId)) void activateBound(fileId);
  }
  // Decision 20: not ready → ready (first load, or after a reload), or the bounded fallback, seeds every Open document.
  if (gateOpened(previous, status)) {
    awaitingReady.delete(generation);
    scheduler?.ready();
  }
}

function onBatch(generation: number, batch: Batch): void {
  metrics.channelMessage();
  if (metrics.enabled) metrics.channelBytes(JSON.stringify(batch).length);
  if (batch.status) onStatus(generation, batch.status);
  for (const event of batch.events) {
    if (event.kind === "diagnostics") queueDiagnostics(generation, event.uri, "push", event.diagnostics);
    else if (event.kind === "progressBegin" || event.kind === "progressReport") {
      const title = "title" in event.value ? event.value.title : undefined;
      const view = useLsp.getState().sessions[generation];
      if (view) updateSession(generation, { progress: { ...view.progress, [event.token]: title ?? view.progress[event.token] ?? "working" } });
    } else {
      const view = useLsp.getState().sessions[generation];
      if (view && event.token in view.progress) {
        const progress = { ...view.progress };
        delete progress[event.token];
        updateSession(generation, { progress });
      }
    }
  }
  const view = useLsp.getState().sessions[generation];
  const name = view ? serverName(view) : "lsp";
  appendLspOutput(batch.logs.map((line) => ({ session: generation, severity: line.severity, text: `[lsp:${name}] ${line.text}` })), batch.droppedLogs);
  void invoke("lsp_ack", { session: generation }).catch(() => {});
}

/** Was the readiness gate open when the latest pull for (session, uri) was sent? */
const sentOpen = new Map<string, boolean>();

const pullTransport = {
  async pull(session: number, uri: string, previousResultId: string | null): Promise<PullReply> {
    sentOpen.set(`${session}\u0000${uri}`, gateOpen(lastStatus.get(session)));
    const reply = await invoke<{ kind: string; report?: PullReport; code?: number; message?: string }>("lsp_pull", { session, uri, previousResultId });
    if (reply.kind === "notReady") {
      const fileId = useSolution.getState().tabs.filter(isFileTab).find((tab) => fileUri(tab.fileId) === uri)?.fileId;
      if (fileId) awaitingReady.get(session)?.add(fileId) ?? awaitingReady.set(session, new Set([fileId]));
      return { kind: "noResult" };
    }
    return reply as PullReply;
  },
  cancel: (session: number, uri: string) => invoke<void>("lsp_cancel_pull", { session, uri }).catch(() => {}),
};

function pullHost(session: number) {
  return {
    openDocs: () => tracker.openDocs(session),
    visible: activeFiles,
    recency: (fileId: string) => tracker.lastActivated(fileId),
    uri: (fileId: string) => tracker.binding(fileId)?.uri ?? null,
    stamp: (fileId: string) => {
      const model = modelFor(fileId);
      return model && tracker.state(fileId) === "open" ? { epoch: tracker.epoch(fileId), versionId: model.getVersionId() } : null;
    },
    flush: (fileId: string) => tracker.flush(fileId),
    accept: (fileId: string, report: PullReport) => {
      metrics.pullReport(report.kind);
      if (report.kind === "full") {
        const uri = tracker.binding(fileId)!.uri;
        const authoritative = isAuthoritative(sentOpen.get(`${session}\u0000${uri}`) ?? false, report.items.length);
        // An earlier empty report is discarded: the stored set and the unknown state stay as they were.
        if (authoritative || report.items.length > 0) queueDiagnostics(session, uri, "pull", report.items, authoritative);
      }
    },
    degraded: (message: string | null) => {
      if (useLsp.getState().sessions[session]?.pullDegraded !== message) updateSession(session, { pullDegraded: message });
    },
  };
}

/** Provider requests (Stage 1c): flush, capture, supersede, cancel and stale rejection live in `requests.ts`. */
export const providerRequests = new ProviderRequests({
  binding: (fileId) => { const binding = tracker.binding(fileId); return binding ? { session: binding.session, uri: binding.uri } : null; },
  stamp: (fileId) => {
    const model = modelFor(fileId);
    return model && tracker.state(fileId) === "open" ? { epoch: tracker.epoch(fileId), versionId: model.getVersionId() } : null;
  },
  flush: (fileId) => tracker.flush(fileId),
  call: (command, args) => invoke<ProviderReply>(command, args),
  cancel: (session, uri, kind) => invoke<void>("lsp_cancel_provider", { session, uri, kind }),
}, (kind, outcome, ms) => metrics.provider(kind, outcome, ms));

// ---- Monaco providers (once per language; capability-checked per call) ----

const registrations = new ProviderRegistrations();

function sessionCaps(fileId: string) {
  const binding = tracker.binding(fileId);
  return binding && tracker.state(fileId) === "open" ? lastStatus.get(binding.session)?.caps ?? null : null;
}

function registerProviders(monaco: Monaco): void {
  for (const id of MONACO_IDS) {
    const language = { id };
    registrations.ensure(language.id, "hover", "", () => monaco.languages.registerHoverProvider(language.id, {
      async provideHover(model: editor.ITextModel, position: Position, token: CancellationToken) {
        const fileId = fileIdOf(model);
        if (!fileId || !providerAvailable(sessionCaps(fileId), "hover")) return null;
        const { line, character } = toLspPosition(position.lineNumber, position.column);
        return hoverToMonaco(await providerRequests.request("hover", fileId, { line, character }, token)) as languages.Hover | null;
      },
    }));
    registrations.ensure(language.id, "documentSymbol", "", () => monaco.languages.registerDocumentSymbolProvider(language.id, {
      async provideDocumentSymbols(model: editor.ITextModel, token: CancellationToken) {
        const fileId = fileIdOf(model);
        if (!fileId || !providerAvailable(sessionCaps(fileId), "documentSymbol")) return null;
        const { symbols, dropped } = symbolsToMonaco(await providerRequests.request("documentSymbol", fileId, {}, token));
        // Visible beyond the Output tab: the chip detail names the truncation until a complete result replaces it.
        chipNotice(fileId, "Outline ", dropped > 0 ? `Outline limited to ${symbols.length} symbols; +${dropped} more not shown` : null);
        return symbols as unknown as languages.DocumentSymbol[];
      },
    }));
    registrations.ensure(language.id, "definition", "", () => monaco.languages.registerDefinitionProvider(language.id, {
      async provideDefinition(model: editor.ITextModel, position: Position, token: CancellationToken) {
        const fileId = fileIdOf(model);
        if (!fileId || !providerAvailable(sessionCaps(fileId), "definition")) return null;
        const { line, character } = toLspPosition(position.lineNumber, position.column);
        return asLocations(monaco, locationsToTargets(await providerRequests.request("definition", fileId, { line, character }, token)));
      },
    }));
    registrations.ensure(language.id, "references", "", () => monaco.languages.registerReferenceProvider(language.id, {
      async provideReferences(model: editor.ITextModel, position: Position, context: languages.ReferenceContext, token: CancellationToken) {
        const fileId = fileIdOf(model);
        if (!fileId || !providerAvailable(sessionCaps(fileId), "references")) return null;
        const { line, character } = toLspPosition(position.lineNumber, position.column);
        const { targets, dropped } = referencesToTargets(await providerRequests.request("references", fileId,
          { line, character, includeDeclaration: context.includeDeclaration }, token));
        chipNotice(fileId, "References ", dropped > 0 ? `References limited to ${targets.length}; +${dropped} more not shown` : null);
        return asLocations(monaco, targets);
      },
    }));
    registrations.ensure(language.id, "codeAction", "", () => monaco.languages.registerCodeActionProvider(language.id, {
      async provideCodeActions(model: editor.ITextModel, range: IRange, context: languages.CodeActionContext, token: CancellationToken) {
        const none = { actions: [], dispose() {} };
        const fileId = fileIdOf(model);
        const binding = fileId ? tracker.binding(fileId) : null;
        if (!fileId || !binding || !providerAvailable(sessionCaps(fileId), "codeAction")) return none;
        if (context.only && !"quickfix".startsWith(context.only)) return none;
        const at = { start: toLspPosition(range.startLineNumber, range.startColumn), end: toLspPosition(range.endLineNumber, range.endColumn) };
        const about = diagnosticsAt([...diagnostics.get(binding.session, binding.uri, "pull"), ...diagnostics.get(binding.session, binding.uri, "push")], at);
        if (about.length === 0) return none;
        const versionId = model.getVersionId();
        const result = await providerRequests.request("codeAction", fileId, { range: at, diagnostics: about, triggerKind: context.trigger === 1 ? 1 : 2 }, token);
        return { actions: fixesToMonaco(result, { uri: binding.uri, resource: model.uri, versionId, markers: context.markers }) as unknown as languages.CodeAction[], dispose() {} };
      },
    }, { providedCodeActionKinds: ["quickfix"] }));
  }
  registerRename(monaco);
  // Decision 46: Monaco never creates a model for a navigation target itself; Craidd's tab logic opens it.
  // attachMonaco runs once, so this registers once.
  monaco.editor.registerEditorOpener({
    async openCodeEditor(source: editor.ICodeEditor, resource: Uri, selectionOrPosition?: IRange | IPosition) {
      const sourceModel = source?.getModel?.();
      const origin = sourceModel ? fileIdOf(sourceModel) : null;
      const result = await openTarget(navigationDeps(), resource.scheme, resource.path, selectionOrPosition as Selection | undefined, origin);
      return result !== "ignored";
    },
  });
}

function asLocations(monaco: Monaco, targets: Target[]): languages.Location[] {
  return targets.map((target) => ({ uri: monaco.Uri.file(target.path), range: target.range }));
}

/** Ownership comes from the single backend resolver (`lsp_attribute`); the store opens or focuses the tab. */
function navigationDeps(): NavigationDeps {
  return {
    isOpen: (path) => useSolution.getState().tabs.filter(isFileTab).some((tab) => tab.fileId === path),
    isReadOnly: (path) => useSolution.getState().tabs.filter(isFileTab).find((tab) => tab.fileId === path)?.readOnly === true,
    holder: (path) => tracker.holderTab(path),
    owner: async (path) => {
      const solution = useSolution.getState().solution;
      if (!solution) return null;
      const [who] = await invoke<{ projectId: string | null; ambiguous: string[] }[]>("lsp_attribute", { paths: [path], solution, languages: languageTable() });
      return who && !who.ambiguous?.length ? { projectId: who.projectId } : null;
    },
    reveal: (path, line, column) => useSolution.getState().revealFile(path, line, column),
    // Decisions 49-51: a path the originating session returned is read once (text only, size-capped), shown
    // as a read-only tab, and bound to that session with its canonical-path URI. Anything else is refused.
    unowned: async (path, line, column, origin) => {
      const binding = origin ? tracker.binding(origin) : null;
      const held = tracker.binding(path);
      // Already open here and held by the navigating session (and not ended): focus it, nothing to rebind.
      if (binding && held?.session === binding.session && useSolution.getState().tabs.filter(isFileTab).some((tab) => tab.fileId === path)) {
        await useSolution.getState().revealFile(path, line, column);
        return;
      }
      if (!binding) {
        // No live session to read or bind through: an already-open read-only tab is still focused (its `ended` note stays).
        if (useSolution.getState().tabs.filter(isFileTab).some((tab) => tab.fileId === path)) await useSolution.getState().revealFile(path, line, column);
        else appendLspOutput([{ session: 0, severity: 3, text: `[lsp] ${path} is outside the solution's projects and there is no language-server session to read it through` }]);
        return;
      }
      try {
        const target = await invoke<{ path: string; text: string; languageId?: string | null }>("lsp_read_target", { session: binding.session, path });
        useSolution.getState().revealReadOnly(target.path, target.text, line, column);
        tracker.bind(target.path, { ...binding, languageId: target.languageId ?? binding.languageId, uri: fileUri(target.path), canonical: target.path, syncKind: "incremental" });
        refreshDocInfo(target.path);
        void activateBound(target.path);
      } catch (error) {
        appendLspOutput([{ session: binding.session, severity: 2, text: `[lsp] could not open ${path}: ${String(error)}` }]);
      }
    },
  };
}

// ---- Rename (S4-7c): Craidd's own command; Monaco has no rename provider, so its own never appears ----

const RENAME_IDS = new Set(["typescript", "javascript"]);

function registerRename(monaco: Monaco): void {
  monaco.editor.addEditorAction({
    id: "craidd.renameSymbol", label: "Rename Symbol", keybindings: [monaco.KeyCode.F2],
    precondition: "editorLangId == typescript || editorLangId == javascript", keybindingContext: "editorTextFocus",
    contextMenuGroupId: "1_modification", contextMenuOrder: 1.1,
    run: async (source: editor.ICodeEditor) => {
      const model = source.getModel();
      const position = source.getPosition();
      const fileId = model ? fileIdOf(model as editor.ITextModel) : null;
      if (!fileId || !position) return;
      const at = toLspPosition(position.lineNumber, position.column);
      const waited = await untilAttached(fileId);
      const target = waited === "cancelled" ? null : await renameTarget(fileId, at);
      if (target === null || (waited === "waited" && !waitingShown())) return;
      useRename.setState({ host: renameHost, dialog: typeof target === "string" ? { reason: target } : { target } });
    },
  });
}

const waitingShown = () => { const { dialog } = useRename.getState(); return dialog !== null && "waiting" in dialog; };

/** Whether the file is on its way to a server, so that waiting can help. */
function attaching(fileId: string): boolean {
  const { enabled, docs } = useLsp.getState();
  const info = docs[fileId];
  if (!enabled || !info) return false;
  if (info.kind !== "bound") return info.kind === "waiting";
  const status = lastStatus.get(info.session);
  // An attach binds the file just before it records the session's first status.
  if (!status) return true;
  if (isTerminal(status.phase)) return false;
  return status.phase !== "ready" || (info.state === "pending" && providerAvailable(status.caps, "rename"));
}

/**
 * A file joins its server a moment after it is shown, so that opening files stays fast. Someone who presses F2 before
 * that is asking for the server: attach now, and say so until the file is there. Leaving the dialog gives up.
 */
async function untilAttached(fileId: string): Promise<"ready" | "waited" | "cancelled"> {
  (fileId === useSolution.getState().activeFileId ? gate : sideGate).launchNow();
  if (!attaching(fileId)) return "ready";
  useRename.setState({ dialog: { waiting: true } });
  await new Promise<void>((resolve) => {
    const stops: (() => void)[] = [];
    const check = () => { if (!attaching(fileId) || !waitingShown()) done(); };
    const done = () => { for (const stop of stops.splice(0)) stop(); resolve(); };
    const timer = setTimeout(done, RENAME_WAIT_MS);
    stops.push(() => clearTimeout(timer), useLsp.subscribe(check), useRename.subscribe(check));
    check();
  });
  return waitingShown() ? "waited" : "cancelled";
}

/** What the cursor is on, or why it cannot be renamed. */
async function renameTarget(fileId: string, at: { line: number; character: number }) {
  const tab = useSolution.getState().tabs.filter(isFileTab).find((t) => t.fileId === fileId);
  if (tab?.readOnly) return "This file is open read-only.";
  const binding = tracker.binding(fileId);
  if (!binding || attaching(fileId) || !providerAvailable(sessionCaps(fileId), "rename")) return `Renaming needs the TypeScript language server, to find every use in the project. ${noServerReason(fileId)}`;
  let why = "There is nothing here that can be renamed.";
  const found = await providerRequests.request("prepareRename", fileId, at, undefined, (reason) => { why = reason; }) as { placeholder?: string } | null;
  if (typeof found?.placeholder !== "string") return why;
  if (!isName(found.placeholder)) return `"${found.placeholder}" is text in quotes, not a name. Craidd renames names only.`;
  return { fileId, session: binding.session, ...at, old: found.placeholder };
}

function noServerReason(fileId: string): string {
  const { enabled, docs, sessions } = useLsp.getState();
  if (!enabled) return "Language servers are turned off.";
  const info = docs[fileId];
  if (info?.kind === "unavailable" || info?.kind === "symlinked") return info.reason;
  if (info?.kind === "notRouted") return `This file has none: ${info.reason}.`;
  if (info?.kind === "ended" || (info?.kind === "bound" && isTerminal(sessions[info.session]?.status.phase ?? "exited"))) return "It has stopped. Restart it from the status bar.";
  if (info?.kind === "bound" && info.alias) return `This file is open under another name: ${info.alias}.`;
  if (info?.kind === "bound" && lastStatus.get(info.session)?.phase === "ready") return "It has not finished reading this file. Try again in a moment.";
  return "It is still starting. Try again in a moment.";
}

const renameTabs = () => useSolution.getState().tabs.filter(isFileTab).filter((tab) => RENAME_IDS.has(tab.monacoLanguage));
const onServer = (fileId: string, session: number) => tracker.binding(fileId)?.session === session && tracker.state(fileId) === "open";

/** The tab's model, made now if its editor has not been shown yet; the editor finds it by path later. */
function modelOfTab(fileId: string): editor.ITextModel {
  const tab = useSolution.getState().tabs.filter(isFileTab).find((t) => t.fileId === fileId);
  const model = modelFor(fileId) ?? (tab && monacoRef ? monacoRef.editor.createModel(tab.content, tab.monacoLanguage, monacoRef.Uri.parse(fileId)) : null);
  if (!model) throw new Error(`${fileId} is not open`);
  return model;
}

const renameHost: RenameHost = {
  tabs: () => renameTabs().map((tab) => ({ fileId: tab.fileId, name: tab.name, dirty: tab.dirty, inSync: tab.diskState === "inSync", readOnly: tab.readOnly === true })),
  // A tab not clicked since the window opened is unknown to the server, which reads the disk for it. Each one of this
  // project is opened there now, so that what the user sees and what the server has are the same before and after.
  settle: async (target) => {
    await useSolution.getState().refreshDiskStates({ verifyContent: true });
    const { solution } = useSolution.getState();
    const project = tracker.binding(target.fileId)?.projectId;
    const waiting = renameTabs().filter((tab) => !tab.readOnly && !onServer(tab.fileId, target.session)).map((tab) => tab.fileId);
    if (solution && project && waiting.length > 0) {
      const languages = languageTable();
      const owners = await invoke<Attribution[]>("lsp_attribute", { paths: waiting, solution, languages });
      for (const fileId of waiting.filter((_, at) => owners[at]?.projectId === project)) {
        const reply = await invoke<AttachReply>("lsp_attach", { file: fileId, solution, languages, reason: "revalidate", builds: selectedBuildSlots() });
        if (reply.kind !== "routed" || reply.session !== target.session || reply.viaSymlink) continue;
        modelOfTab(fileId);
        tracker.bind(fileId, bindingOf(reply));
        await activateBound(fileId);
      }
    }
    await Promise.all(renameTabs().map((tab) => tracker.flush(tab.fileId)));
  },
  onServer,
  stamp: (fileId) => `${tracker.binding(fileId)?.session ?? 0}/${tracker.epoch(fileId)}/${modelFor(fileId)?.getVersionId() ?? 0}`,
  ask: async (target, name) => {
    let why = "The language server gave no answer. Nothing was changed.";
    const tabs = useSolution.getState().tabs.filter(isFileTab).map((tab) => tab.fileId);
    const plan = onServer(target.fileId, target.session) ? await providerRequests.request("rename", target.fileId,
      { line: target.line, character: target.character, oldName: target.old, newName: name, tabs }, undefined, (reason) => { why = reason; }) : null;
    if (!plan) throw new Error(why);
    return plan as Omit<RenamePlan, "stamps">;
  },
  text: (fileId) => modelOfTab(fileId).getValue(),
  textAt: (fileId, range) => modelOfTab(fileId).getValueInRange(toMonacoRange(range)),
  edit: (fileId, edits) => {
    const model = modelOfTab(fileId);
    let back: RenamePlan["files"][number]["edits"] = [];
    model.pushStackElement();
    model.pushEditOperations(null, edits.map((edit) => ({ range: toMonacoRange(edit.range), text: edit.newText })), (inverse) => {
      back = inverse.map(({ range, text }) => ({ newText: text ?? "", range: { start: toLspPosition(range.startLineNumber, range.startColumn), end: toLspPosition(range.endLineNumber, range.endColumn) } }));
      return null;
    });
    model.pushStackElement();
    return back;
  },
  undo: (fileId) => { void (modelOfTab(fileId) as unknown as { undo(): unknown }).undo(); },
  publish: async () => {
    const { publishLinkedWindow } = await import("../../store/linkedWindowsStore");
    await publishLinkedWindow(useSolution.getState().solution, useSolution.getState().clnPath);
  },
  write: (ticket, revert) => invoke<void>("lsp_rename_write", { ticket, revert }),
};

// ---- Completion (F3: Craidd-owned acceptance, DA-15) ----

const completionEntries = new Map<string, Entry>();
let acceptRegistered = false;

/** A notice on existing surfaces only (decision 44): an Output line (when `text` is set) and the chip's detail. */
function chipNotice(fileId: string, prefix: string, text: string | null, output = true): void {
  sessionNotice(tracker.binding(fileId)?.session, prefix, text, output);
}
function sessionNotice(session: number | undefined, prefix: string, text: string | null, output: boolean): void {
  if (text !== null && output) appendLspOutput([{ session: session ?? 0, severity: 2, text: `[lsp] ${text}` }]);
  const view = session === undefined ? undefined : useLsp.getState().sessions[session];
  if (session !== undefined && view) {
    const notes = withNotice(view.notes, prefix, text);
    if (notes.length !== (view.notes ?? []).length || notes.some((n, i) => n !== view.notes?.[i])) updateSession(session, { notes });
  }
}
const multiCursorNoted = new Set<number>();
/** Once per session, not per keystroke. */
function noteMultiCursor(fileId: string): void {
  const session = tracker.binding(fileId)?.session ?? 0;
  if (multiCursorNoted.has(session)) return;
  multiCursorNoted.add(session);
  appendLspOutput([{ session, severity: 3, text: "[lsp] completion that needs the language server to finish it is not offered while several cursors are active" }]);
}
const completionNotice = (fileId: string, text: string) => chipNotice(fileId, "Completion ", text);

/**
 * Registered once per language when its first ready session reports the trigger characters (never hardcoded);
 * re-registered only if a later session reports different ones.
 */
function ensureCompletion(monaco: Monaco, languageId: string, caps: NegotiatedCaps | null): void {
  if (!providerAvailable(caps, "completion")) return;
  if (!acceptRegistered) {
    acceptRegistered = true;
    guardMultiCursor(monaco, (model) => { const id = fileIdOf(model as editor.ITextModel); return Boolean(id) && [...completionEntries.values()].some((e) => e.fileId === id); });
    registerAcceptCommand(monaco, {
      entry: (id) => completionEntries.get(id),
      resolve: async (id) => {
        const entry = completionEntries.get(id);
        if (!entry) return null;
        return await providerRequests.request("completionResolve", entry.fileId, { item: entry.item }) as LspItem | null;
      },
      notice: completionNotice,
    });
  }
  const chars = triggerCharacters(caps);
  registrations.ensure(languageId, "completion", chars.join("\u0000"), () => monaco.languages.registerCompletionItemProvider(languageId, {
    triggerCharacters: chars,
    async provideCompletionItems(model: editor.ITextModel, position: Position, context: languages.CompletionContext, token: CancellationToken) {
      const fileId = fileIdOf(model);
      const live = fileId ? sessionCaps(fileId) : null;
      if (!fileId || !providerAvailable(live, "completion")) return { suggestions: [] };
      const { line, character } = toLspPosition(position.lineNumber, position.column);
      const { triggerKind, triggerCharacter } = contextToLsp(context);
      const result = await providerRequests.request("completion", fileId, { line, character, triggerKind, triggerCharacter }, token);
      for (const key of [...completionEntries.keys()]) if (completionEntries.get(key)!.fileId === fileId) completionEntries.delete(key);
      const word = model.getWordUntilPosition(position);
      const focused = monaco.editor.getEditors().find((e: editor.ICodeEditor) => e.getModel() === model);
      const several = hasSeveralCursors(monaco, model);
      if (several) noteMultiCursor(fileId);
      const mode = focused?.getOption(monaco.editor.EditorOption.suggest).insertMode === "replace" ? "replace" : "insert";
      return listToMonaco(result, {
        word: { lineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn,
          text: model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: word.startColumn, endLineNumber: position.lineNumber, endColumn: word.endColumn }) },
        resolveProvider: live?.completion?.resolve === true, mode, ownedKey: declared.get(tracker.binding(fileId)?.session ?? -1)?.ownedAcceptKey, ownedCommand: ACCEPT_COMMAND, allowOwned: !several,
        register: (id, item) => { const key = `${fileId}\u0000${id}`; completionEntries.set(key, { item, fileId, position: { line: line, character } }); return key; },
      }) as unknown as languages.CompletionList;
    },
  }));
}

/**
 * Signature help (Stage 2, every adapter): registered per Monaco language when a ready session reports its trigger
 * characters, re-registered only if a later session reports different ones; capability-checked per call.
 */
function ensureSignatureHelp(monaco: Monaco, languageId: string, caps: NegotiatedCaps | null): void {
  if (!providerAvailable(caps, "signatureHelp")) return;
  const { trigger, retrigger } = signatureCharacters(caps);
  registrations.ensure(languageId, "signatureHelp", `${trigger.join("\u0000")}\u0001${retrigger.join("\u0000")}`, () => monaco.languages.registerSignatureHelpProvider(languageId, {
    signatureHelpTriggerCharacters: trigger,
    signatureHelpRetriggerCharacters: retrigger,
    async provideSignatureHelp(model: editor.ITextModel, position: Position, token: CancellationToken, context: languages.SignatureHelpContext) {
      const fileId = fileIdOf(model);
      if (!fileId || !providerAvailable(sessionCaps(fileId), "signatureHelp")) return null;
      const { line, character } = toLspPosition(position.lineNumber, position.column);
      const lspContext = signatureContextToLsp({ triggerKind: context.triggerKind, triggerCharacter: context.triggerCharacter,
        isRetrigger: context.isRetrigger, activeSignatureHelp: context.activeSignatureHelp as unknown as MonacoSignatureHelp | undefined });
      const value = signatureHelpToMonaco(await providerRequests.request("signatureHelp", fileId, { line, character, ...lspContext }, token));
      return value ? { value: value as unknown as languages.SignatureHelp, dispose() {} } : null;
    },
  }));
}

// ---- Documents and the deferred launch ----

function refreshDocInfo(fileId: string): void {
  const binding = tracker.binding(fileId);
  if (!binding) return;
  useLsp.setState((state) => ({ docs: { ...state.docs, [fileId]: {
    kind: "bound", session: binding.session, alias: tracker.aliasOf(fileId), state: tracker.state(fileId) ?? "pending" } } }));
}

async function activateBound(fileId: string): Promise<void> {
  const binding = tracker.binding(fileId);
  if (!binding || lastStatus.get(binding.session)?.phase !== "ready") return;
  const caps = lastStatus.get(binding.session)?.caps;
  if (caps?.syncUnusable) return;
  binding.syncKind = caps?.sync === "full" ? "full" : "incremental";
  await tracker.activate(fileId);
  if (monacoRef) {
    ensureCompletion(monacoRef, monacoIdOf(fileId), caps ?? null);
    ensureSignatureHelp(monacoRef, monacoIdOf(fileId), caps ?? null);
  }
  refreshDocInfo(fileId);
  for (const scheduler of schedulers.values()) scheduler.activated(fileId);
}

/** Idle-deferred with a bound; WebKitGTK may not expose idle callbacks, and then the bound is the whole deferral. */
const scheduleIdle = (fire: (reason: LaunchReason) => void) => {
  metrics.launchScheduled();
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback((deadline) => fire(deadline.didTimeout ? "timeout" : "idle"), { timeout: LAUNCH_MAX_WAIT_MS });
    return { cancel: () => window.cancelIdleCallback(handle) };
  }
  const handle = window.setTimeout(() => fire("timeout"), LAUNCH_MAX_WAIT_MS);
  return { cancel: () => window.clearTimeout(handle) };
};

const gate = new LaunchGate(scheduleIdle, (reason) => void attachActive(reason), DOCUMENT_EXTENSIONS);
/** The side view's own gate: the two views show different files, and neither attach may replace the other. */
const sideGate = new LaunchGate(scheduleIdle, (reason) => {
  const { sideFileId } = useSplit.getState();
  if (sideFileId) void attach(sideFileId, reason);
}, DOCUMENT_EXTENSIONS);
/** Files the main view has shown. They stay with their server until their tab closes; the others leave with the side view. */
const shownInMain = new Set<string>();

function gateContext(fileId: string) {
  const binding = tracker.binding(fileId);
  return {
    enabled: useLsp.getState().enabled,
    boundToLiveSession: Boolean(binding && !isTerminal(lastStatus.get(binding.session)?.phase ?? "exited")),
    notRouted: useLsp.getState().docs[fileId]?.kind === "notRouted",
  };
}

/** The side view shows a file the main view does not: it needs its server just the same. */
function onSide(): void {
  const { sideFileId } = useSplit.getState();
  const { activeFileId, tabs } = useSolution.getState();
  if (!sideFileId || sideFileId === activeFileId || isNavigationOnly(tabs.filter(isFileTab), sideFileId)) return;
  if (sideGate.onActive(sideFileId, gateContext(sideFileId)) === "activate") void activateBound(sideFileId);
}

/** The side view let go of a file the main view never showed: close it on its server, unless it holds unsaved work. */
function leaveSide(fileId: string): void {
  const tab = useSolution.getState().tabs.filter(isFileTab).find((t) => t.fileId === fileId);
  if (!tab || tab.dirty || shownInMain.has(fileId) || isNavigationOnly([tab], fileId)) return;
  void tracker.close(fileId);
  forgetDocs([fileId]);
}

function forgetDocs(fileIds: string[]): void {
  useLsp.setState((lsp) => {
    if (!fileIds.some((fileId) => fileId in lsp.docs)) return lsp;
    const docs = { ...lsp.docs };
    for (const fileId of fileIds) delete docs[fileId];
    return { docs };
  });
}

/** The visible, active document changed (or startup finished): bound documents activate; others schedule the deferred launch. */
function onActive(): void {
  const fileId = useSolution.getState().activeFileId;
  if (fileId) shownInMain.add(fileId);
  // A read-only navigation tab is bound only by navigation from a live session (decision 51), never by routing.
  if (fileId && isNavigationOnly(useSolution.getState().tabs.filter(isFileTab), fileId)) return;
  const binding = fileId ? tracker.binding(fileId) : null;
  const outcome = fileId ? gate.onActive(fileId, gateContext(fileId)) : "none";
  if (outcome === "activate" && fileId) void activateBound(fileId);
  if (outcome === "activate" && binding && stale.has(binding.session)) revalidateActive();
}

const bindingOf = (reply: AttachRouted): Binding => ({ session: reply.session, uri: reply.uri, canonical: reply.canonical, languageId: reply.languageId,
  projectId: reply.projectId, projectName: reply.projectName, syncKind: "incremental" });

async function attachActive(reason: LaunchReason | "revalidate"): Promise<void> {
  const fileId = useSolution.getState().activeFileId;
  if (!fileId) return;
  await attach(fileId, reason);
  // The user moved on while this attached: re-run for the new active document.
  if (useSolution.getState().activeFileId !== fileId) onActive();
}

/** Revalidate, then route and get-or-start. A failed revalidation is silent: simply no launch. */
async function attach(fileId: string, reason: LaunchReason | "revalidate"): Promise<void> {
  const { solution } = useSolution.getState();
  const tabs = useSolution.getState().tabs.filter(isFileTab);
  if (!gate.startupDone || !solution || !tabs.some((t) => t.fileId === fileId)) return;
  // A read-only navigation tab is bound only by navigation from a live session (decision 51). Routing it would answer
  // "not routed" and overwrite its `ended` note, so an attach (for example after a restart) leaves it alone.
  if (isNavigationOnly(tabs, fileId)) return;
  const key = solutionKey;
  useLsp.setState((state) => ({ docs: { ...state.docs, [fileId]: { kind: "waiting" } } }));
  const languages = languageTable();
  let reply: AttachReply;
  try { reply = await invoke<AttachReply>("lsp_attach", { file: fileId, solution, languages, reason, builds: selectedBuildSlots() }); }
  catch (error) {
    console.warn("[lsp] attach failed:", error);
    // Not left on "waiting": nothing is coming, and the document can use what works without a server.
    useLsp.setState((state) => (state.docs[fileId]?.kind === "waiting" ? { docs: { ...state.docs, [fileId]: { kind: "unavailable", reason: String(error) } } } : state));
    return;
  }
  // Revalidate after the await: same solution, tab still open.
  if (key !== solutionKey || !useSolution.getState().tabs.filter(isFileTab).some((t) => t.fileId === fileId)) return;
  // It was only in the side view, which closed meanwhile.
  if (!shownInMain.has(fileId) && !activeFiles().includes(fileId)) { forgetDocs([fileId]); return; }
  if (reply.kind === "disabled") return;
  if (reply.kind !== "routed") {
    const info = reply.kind === "skipped" ? { kind: "none" as const } : { kind: reply.kind, reason: reply.reason };
    useLsp.setState((state) => ({ docs: { ...state.docs, [fileId]: info } }));
    return;
  }
  if (reply.launched && reason !== "revalidate") metrics.launched(reason);
  // Option B (decision 52): the tab reached the owned file through a symlink, so it is an alias view of it (read-only, decision 12).
  if (reply.viaSymlink) useSolution.getState().markReadOnlyIfClean(fileId);
  const wasProvisional = Boolean(useLsp.getState().sessions[reply.session]?.provisional);
  const redescribed = JSON.stringify(declared.get(reply.session)?.notes ?? []) !== JSON.stringify(reply.diagnosticNotes ?? []);
  declared.set(reply.session, { ownedAcceptKey: reply.ownedAcceptKey ?? null, notes: reply.diagnosticNotes ?? [] });
  stale.delete(reply.session);
  // The Channel's first status batch can arrive before this reply and create the view: merge, never skip.
  useLsp.setState((state) => ({ sessions: { ...state.sessions, [reply.session]: viewWithAttach(state.sessions[reply.session], {
    generation: reply.session, server: reply.server, version: reply.version, root: reply.root, notes: reply.notes, status: reply.status, provisional: reply.provisional ?? null }) } }));
  chipNotes(reply.session);
  // Results already shown are described again: the packages were installed, or they came before this reply.
  if (redescribed || wasProvisional !== Boolean(reply.provisional)) {
    publishProblems();
    for (const uri of diagnostics.uris(reply.session)) for (const route of ["push", "pull"] as const) setMarkers(reply.session, uri, route);
  }
  const binding = bindingOf(reply);
  tracker.bind(fileId, binding);
  refreshDocInfo(fileId);
  moveProject(binding, reply.superseded ?? []);
  if (!lastStatus.has(reply.session)) onStatus(reply.session, reply.status);
  else void activateBound(fileId);
}

/**
 * IDE run N9: the project's server configuration changed (another build folder, a configure, a toolchain change), so
 * its identity is now `binding.session`. Its other open documents still bound to a different live session move here:
 * `bind` closes them on the old server and they open on the new one when next active. Sessions the backend retired
 * because they serve no project any more end as a restart does. One project, one server, no stale flags.
 */
function moveProject(binding: Binding, superseded: number[]): void {
  for (const fileId of moved(useSolution.getState().tabs.filter(isFileTab).map((t) => t.fileId), binding, (id) => tracker.binding(id),
    (session) => !isTerminal(lastStatus.get(session)?.phase ?? "exited"))) {
    tracker.bind(fileId, { ...tracker.binding(fileId)!, session: binding.session, syncKind: "incremental" });
    refreshDocInfo(fileId);
  }
  for (const generation of superseded) afterRestart(generation);
}

/**
 * Re-check the active document's server after something that can change its configuration: the selected build
 * configuration or profile, or a finished build (a configure may have written the database). An unchanged identity
 * attaches to the same session and sends nothing.
 */
function revalidateActive(): void {
  const fileId = useSolution.getState().activeFileId;
  if (!gate.startupDone || !useLsp.getState().enabled || !fileId || isNavigationOnly(useSolution.getState().tabs.filter(isFileTab), fileId)) return;
  const binding = tracker.binding(fileId);
  if (!binding || isTerminal(lastStatus.get(binding.session)?.phase ?? "exited")) return;
  void attachActive("revalidate");
}

/**
 * A session's markers on every model, whether or not a tab still maps to the uri: closing the solution replaces the
 * tabs, so the uri lookup `clearSessionDiagnostics` uses can come up empty while the old model still shows the markers
 * (design: markers are cleared whenever a session ends).
 */
function clearSessionMarkers(generation: number): void {
  const monaco = monacoRef;
  if (!monaco) return;
  for (const model of monaco.editor.getModels()) {
    if (model.isDisposed()) continue;
    for (const route of ["push", "pull"]) monaco.editor.setModelMarkers(model, `lsp:${generation}:${route}`, []);
  }
}

function closeSolution(): void {
  gate.cancel();
  sideGate.cancel();
  shownInMain.clear();
  for (const scheduler of schedulers.values()) scheduler.stop();
  schedulers.clear();
  awaitingReady.clear();
  for (const generation of lastStatus.keys()) { diagnostics.clearSession(generation); clearSessionMarkers(generation); }
  lastStatus.clear();
  declared.clear();
  stale.clear();
  tracker.forgetAll();
  useLsp.setState({ sessions: {}, docs: {}, problems: [], evictedFiles: 0, notRetained: 0 });
  useRename.setState({ dialog: null, applied: null });
  void invoke("lsp_close_solution").catch(() => {});
}

// ---- Monaco's own TypeScript support, where there is no server ----

export function monacoAnswersFor(monaco: Pick<Monaco, "Uri">, model: { uri: { toString(): string } }): boolean {
  const { tabs, solution } = useSolution.getState();
  const key = model.uri.toString();
  const tab = tabs.filter(isFileTab).find((t) => monaco.Uri.parse(t.fileId).toString() === key);
  return monacoAnswers(useLsp.getState(), tab?.fileId ?? null, Boolean(solution));
}

export function onMonacoAnswersChange(listener: () => void): void {
  useLsp.subscribe((state, previous) => {
    if (state.docs !== previous.docs || state.sessions !== previous.sessions || state.enabled !== previous.enabled || state.decided !== previous.decided) listener();
  });
  useSolution.subscribe((state, previous) => { if (state.activeFileId !== previous.activeFileId || state.solution !== previous.solution) listener(); });
}

/** Where Craidd cannot watch every folder, the moments something may have changed files stand in for it. */
function checkFiles(): void {
  if ([...lastStatus.values()].some((status) => status.fileChecks && !isTerminal(status.phase))) void invoke("lsp_check_files").catch(() => {});
}

// ---- Wiring ----

let wired = false;

/** Called with Monaco once an editor has mounted. Idempotent. */
export function attachMonaco(monaco: Monaco): void {
  if (monacoRef) return;
  monacoRef = monaco;
  registerProviders(monaco);
  const watch = (model: editor.ITextModel) => {
    const fileId = fileIdOf(model);
    if (fileId) {
      tracker.modelCreated(fileId);
      restoreMarkers(fileId);
      // A bound document waiting for its model (the editor mounted after the attach).
      if (activeFiles().includes(fileId)) void activateBound(fileId);
    }
    model.onDidChangeContent((event) => {
      const id = fileIdOf(model);
      if (id) tracker.modelChanged(id, { changes: event.changes, isFlush: event.isFlush, eol: event.eol });
    });
    model.onWillDispose(() => { const id = fileIdOf(model); if (id) tracker.modelWillDispose(id); });
  };
  monaco.editor.getModels().forEach(watch);
  monaco.editor.onDidCreateModel(watch);
}

/** Startup and session restore have finished; launches may now be scheduled. */
export async function startupComplete(): Promise<void> {
  metrics.startupInteractive();
  if (wired) return;
  wired = true;
  metrics.install((line) => appendLspOutput([{ session: 0, severity: 4, text: line }]),
    () => ({ pullNeeded: [...schedulers.values()].reduce((n, s) => n + s.flagged().length, 0) }));
  let enabled = false;
  try { enabled = await invoke<boolean>("lsp_enabled"); } catch { useLsp.setState({ decided: true }); return; }
  useLsp.setState({ enabled, decided: true });
  if (!enabled) return;
  const channel = new Channel<{ session: number; batch: Batch }>();
  channel.onmessage = (event) => onBatch(event.session, event.batch);
  await invoke("lsp_subscribe", { channel });
  solutionKey = useSolution.getState().clnPath ?? useSolution.getState().rootPath;
  useSolution.subscribe((state, previous) => {
    const key = state.clnPath ?? state.rootPath;
    if (key !== solutionKey) { solutionKey = key; closeSolution(); }
    if (state.tabs !== previous.tabs) {
      const open = new Set(state.tabs.filter(isFileTab).map((t) => t.fileId));
      const gone = previous.tabs.filter(isFileTab).map((t) => t.fileId).filter((fileId) => !open.has(fileId));
      for (const fileId of gone) { void tracker.close(fileId); shownInMain.delete(fileId); }
      // IDE run N8: a closed, renamed or Saved As path leaves the docs bookkeeping too, not only the tracker.
      if (gone.length > 0) forgetDocs(gone);
    }
    if (state.activeFileId !== previous.activeFileId) {
      onActive();
      // The main view moved off the side view's file before that file had attached.
      const { sideFileId } = useSplit.getState();
      if (sideFileId && !useLsp.getState().docs[sideFileId]) onSide();
    }
  });
  // IDE run N9: a configuration switch or a build can change a project's server identity; re-check the active document.
  useBuild.subscribe((state, previous) => {
    if (state.mainChoices.build !== previous.mainChoices.build || state.selectedProfileName !== previous.selectedProfileName
      || (state.status === "success" && previous.status !== "success")) revalidateActive();
    if (previous.status === "running" && state.status !== "running") checkFiles();
  });
  useSplit.subscribe((state, previous) => {
    if (state.sideFileId === previous.sideFileId) return;
    if (previous.sideFileId) leaveSide(previous.sideFileId);
    onSide();
  });
  window.addEventListener("craidd:file-saved", (event) => { void tracker.saved((event as CustomEvent<string>).detail); });
  window.addEventListener("focus", () => { for (const scheduler of schedulers.values()) scheduler.focused(); checkFiles(); });
  window.addEventListener("craidd:terminal-quiet", checkFiles);
  window.addEventListener("craidd:outside-edit", checkFiles);
  // Decision 21: a manifest Craidd saved or reloaded from disk (its saved content changed).
  useSolution.subscribe((state, previous) => {
    for (const tab of state.tabs.filter(isFileTab)) {
      if (!/\.(toml|json|yaml)$/.test(tab.fileId)) continue; // a cheap pre-filter; the backend knows the manifests
      const before = previous.tabs.filter(isFileTab).find((t) => t.fileId === tab.fileId);
      if (before && before.originalContent !== tab.originalContent) {
        void invoke<{ reloaded: number[]; restarted: number[]; recheck?: boolean } | null>("lsp_manifest_changed", { path: tab.fileId })
          // Decision 33: a moved workspace root is a new identity; the backend stopped the old session.
          .then((reply) => {
            for (const generation of reply?.restarted ?? []) afterRestart(generation);
            if (reply?.recheck) { for (const session of lastStatus.keys()) stale.add(session); revalidateActive(); }
          })
          .catch(() => {});
      }
    }
  });
  sideGate.complete();
  onSide();
  // Wiring is complete: launches may now be scheduled. With CRAIDD_LSP=0 this is never reached.
  gate.complete();
  onActive();
}

/** The user's restart action: the old session stops; the active document attaches a fresh one. */
export async function restartSession(generation: number): Promise<void> {
  await invoke("lsp_restart", { session: generation });
  afterRestart(generation);
}

/** The old session is stopping: unbind its documents and attach the active one afresh. */
function afterRestart(generation: number): void {
  const affected = tracker.sessionEnded(generation);
  useLsp.setState((state) => {
    const docs = { ...state.docs };
    for (const [fileId, info] of Object.entries(docs)) if (info.kind === "bound" && info.session === generation) delete docs[fileId];
    return { docs: { ...docs, ...endedDocs(affected, useSolution.getState().tabs.filter(isFileTab), generation) } };
  });
  gate.scheduleLaunch();
  onSide();
}

export function showLspOutput(): void { window.dispatchEvent(new CustomEvent("craidd:show-output", { detail: "lsp" })); }
