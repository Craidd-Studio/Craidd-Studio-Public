import { create } from "zustand";
import type { ProcessInfo } from "../components/dialogs/AttachProcessDialog";
import { revealDebugSource } from "../lib/debugSource";
import { useBreakpoints } from "./breakpointStore";
import { useSolution } from "./solutionStore";
import type { OrderRequest } from "../types/project";
import { appendOutput, claimOutput, debugIsActive } from "../lib/outputPresentation";

type DebugStatus = "idle" | "building" | "starting" | "running" | "paused" | "terminated" | "error";
export interface DebugFrame { id: number; name: string; line: number; source?: { path?: string; name?: string }; craiddSourceAvailable?: boolean }
export const hasDebugSourceLine = (frame?: DebugFrame): boolean => frame?.craiddSourceAvailable === true
  && Boolean(frame.source?.path) && frame.line > 0;
export interface DebugVariable { name: string; value: string; type?: string; variablesReference: number }
export interface DebugThread { id: number; name: string; state: "running" | "paused" | "unknown"; reason?: string | null; incarnation: number; observedMs: number; ranMs: number; runObserved: boolean; receivedAt?: number }
export interface CompletedDebugThread { id: number; name: string; incarnation: number; observedMs: number; ranMs: number; runObserved: boolean }
interface DebugEvent {
  target?: ProcessInfo; attached?: boolean; module?: { reason?: string; module?: DebugModule };
  status: DebugStatus | "target" | "module" | "output" | "scopes" | "variables" | "threads" | "threadSelected" | "inspection" | "capabilities"
    | "nativeStepRejected" | "nativeHoldsReleased" | "nativeReleaseFailed" | "exclusiveStepRejected" | "exclusiveReleaseResult";
  text?: string;
  reason?: string;
  /** What LLDB says about an "exception", such as the signal. */
  detail?: string | null;
  file?: string;
  line?: number;
  frames?: DebugFrame[];
  variables?: DebugVariable[];
  nativeRouted?: boolean;
  threadId?: number;
  sessionKey?: string;
  selectionEpoch?: number;
  threads?: DebugThread[];
  completed?: CompletedDebugThread[];
  stale?: boolean;
  error?: string;
  allThreadsStopped?: boolean;
  nativeSingleStep?: boolean;
  retryable?: boolean;
  exclusiveNext?: boolean;
  exclusiveMethod?: "dap" | "experimentalManaged" | "none";
  language?: string;
  success?: boolean;
}

export interface DebugModule { id: string | number; name?: string; path?: string; symbolStatus?: string; symbolFilePath?: string }

interface ExclusiveStepTarget { sessionKey: string; id: number; name: string }

interface DebugState {
  target: ProcessInfo | null; attached: boolean; modules: DebugModule[];
  attach: (target: ProcessInfo, adapter: string) => Promise<void>;
  refreshModules: () => Promise<void>;
  status: DebugStatus;
  output: string;
  /** See claimOutput. */
  outputTurn: number;
  reason: string | null;
  detail: string | null;
  file: string | null;
  line: number | null;
  frames: DebugFrame[];
  variables: DebugVariable[];
  threads: DebugThread[];
  completedThreads: CompletedDebugThread[];
  threadsStale: boolean;
  allThreadsStopped: boolean;
  threadSessionKey: string | null;
  nativeSingleStepSessionKey: string | null;
  nativeStepTarget: { sessionKey: string; id: number; name: string } | null;
  nativeStepOutcome: string | null;
  nativeReleaseFailed: boolean;
  nativeCanRetryRelease: boolean;
  selectedThreadId: number | null;
  selectionEpoch: number;
  inspectionError: string | null;
  exclusiveNextSessionKey: string | null;
  exclusiveMethod: "dap" | "experimentalManaged" | null;
  threadLanguage: string | null;
  exclusiveStepTarget: ExclusiveStepTarget | null;
  exclusiveStepOutcome: string | null;
  start: (method: "cargo" | "dotnet" | "cmake" | "node", cwd: string, profile: string, commandArgs?: string[], env?: Record<string, string>, order?: OrderRequest, program?: string, note?: string) => Promise<void>;
  control: (action: "continue" | "pause" | "stepOver" | "stepInto" | "stepOut" | "stop") => Promise<void>;
  /** Pause one window of a Tauri app, leaving Rust running. */
  pauseWindow: (threadId: number) => Promise<void>;
  selectThread: (threadId: number) => Promise<void>;
  refreshThreads: () => Promise<void>;
  stepNativeThreadOnly: () => Promise<void>;
  releaseNativeHolds: () => Promise<void>;
  stepThreadOnly: () => Promise<void>;
  releaseThreadHolds: () => Promise<void>;
}

export const useDebug = create<DebugState>((set, get) => ({
  target: null, attached: false, modules: [],
  attach: async (target, adapter) => {
    if (["building", "starting", "running", "paused"].includes(get().status)) throw new Error("End the existing debugger session before attaching");
    set({ status: "starting", target, attached: true, modules: [], output: `Attaching to ${target.name} · PID ${target.pid}…\n`,
      frames: [], variables: [], threads: [], completedThreads: [], file: null, line: null, threadSessionKey: null,
      threadsStale:false,allThreadsStopped:false,nativeSingleStepSessionKey:null,nativeStepTarget:null,nativeStepOutcome:null,nativeReleaseFailed:false,nativeCanRetryRelease:false,
      selectedThreadId:null,selectionEpoch:0,inspectionError:null,exclusiveNextSessionKey:null,exclusiveMethod:null,threadLanguage:null,exclusiveStepTarget:null,exclusiveStepOutcome:null });
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("attach_to_process", { requestSpec: { target: {pid:target.pid,birth:target.birth}, adapter,
        solutionPath: useSolution.getState().clnPath ?? "", breakpoints: useBreakpoints.getState().points } });
    } catch (error) { set({status:"error", output:appendOutput(get().output,String(error))}); throw error; }
  },
  refreshModules: async () => {
    const target=get().target;if(!target)return;
    try { const { invoke }=await import("@tauri-apps/api/core");const paths=await invoke<string[]>("process_modules",{target:{pid:target.pid,birth:target.birth}});
      if(get().target?.pid!==target.pid||get().target?.birth!==target.birth)return;
      const reported=get().modules;set({modules:paths.map(path=>reported.find(m=>m.path===path)??{id:path,path,name:path.split("/").pop(),symbolStatus:"Mapped module · symbols not verified"})});
    } catch(e){set({output:appendOutput(get().output,`Modules: ${String(e)}`)});}
  },
  status: "idle", output: "", outputTurn: 0, reason: null, detail: null, file: null, line: null, frames: [], variables: [],
  threads: [], completedThreads: [], threadsStale: false, allThreadsStopped: false, threadSessionKey: null, nativeSingleStepSessionKey: null,
  nativeStepTarget: null, nativeStepOutcome: null, nativeReleaseFailed: false, nativeCanRetryRelease: false,
  selectedThreadId: null, selectionEpoch: 0, inspectionError: null,
  exclusiveNextSessionKey: null, exclusiveMethod: null, threadLanguage: null, exclusiveStepTarget: null, exclusiveStepOutcome: null,
  start: async (method, cwd, profile, commandArgs = [], env = {}, order, program, note = "") => {
    if (["building", "starting", "running", "paused"].includes(get().status)) return;
    const language = method === "cargo" ? "Rust" : method === "dotnet" ? "C#" : "C++";
    const opening = method === "node" ? `$ ${program ?? "node"} ${commandArgs.join(" ")}\n` : `Building a debuggable ${language} executable…\n`;
    set({ target: null, attached: false, modules: [], status: "building", output: note + opening, frames: [], variables: [], file: null, line: null,
      threads: [], completedThreads: [], threadsStale: false, allThreadsStopped: false, threadSessionKey: null,
      nativeSingleStepSessionKey: null, nativeStepTarget: null, nativeStepOutcome: null, nativeReleaseFailed: false, nativeCanRetryRelease: false,
      selectedThreadId: null, selectionEpoch: 0, inspectionError: null,
      exclusiveNextSessionKey: null, exclusiveMethod: null, threadLanguage: null, exclusiveStepTarget: null, exclusiveStepOutcome: null });
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const solutionPath = useSolution.getState().clnPath;
      if (!solutionPath) throw new Error("Open a solution before starting the debugger");
      await invoke("start_debug", { requestSpec: { cwd, method, profile, solutionPath, commandArgs, env, order, program,
        breakpoints: useBreakpoints.getState().points } });
    } catch (error) {
      const cancelled = String(error).includes("Debug build cancelled") || String(error).includes("Build order cancelled");
      set({ status: cancelled ? "terminated" : "error", output: get().output.trimEnd().endsWith(String(error)) ? get().output : appendOutput(get().output, String(error)) });
    }
  },
  control: async (action) => {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("debug_control", { action });
    } catch (error) { set({ output: get().output + `Debug ${action} failed: ${String(error)}\n` }); }
  },
  pauseWindow: async (threadId) => {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("debug_pause_window", { threadId });
  },
  selectThread: async (threadId) => {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("debug_select_thread", { threadId });
  },
  refreshThreads: async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("debug_refresh_threads");
  },
  stepNativeThreadOnly: async () => {
    const state = get();
    const sessionKey = state.threadSessionKey;
    const selected = state.threads.find((thread) => thread.id === state.selectedThreadId);
    if (!sessionKey || state.nativeSingleStepSessionKey !== sessionKey || state.status !== "paused"
      || state.threadsStale || !state.allThreadsStopped || state.nativeStepTarget || state.nativeReleaseFailed || state.exclusiveStepTarget
      || !selected || selected.state !== "paused" || !hasDebugSourceLine(state.frames[0])) {
      throw new Error("Select a paused native thread at a source line after all threads have stopped");
    }
    set({ nativeStepTarget: { sessionKey, id: selected.id, name: selected.name }, nativeStepOutcome: null });
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("debug_step_native_thread_only", { sessionKey, threadId: selected.id, incarnation: selected.incarnation });
    } catch (error) {
      set({ nativeStepTarget: null, nativeStepOutcome: `One-thread Step failed: ${String(error)}` });
      throw error;
    }
  },
  releaseNativeHolds: async () => {
    const state = get();
    const sessionKey = state.threadSessionKey;
    if (!sessionKey || state.nativeSingleStepSessionKey !== sessionKey || state.status !== "paused"
      || state.threadsStale || !state.allThreadsStopped || (!state.nativeStepTarget && !state.nativeCanRetryRelease)) {
      throw new Error("Wait for an all-thread stop with native holds pending");
    }
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("debug_release_native_holds", { sessionKey });
  },
  stepThreadOnly: async () => {
    const state = get();
    const sessionKey = state.threadSessionKey;
    const id = state.selectedThreadId;
    const selected = state.threads.find((thread) => thread.id === id);
    if (!sessionKey || state.exclusiveNextSessionKey !== sessionKey || state.status !== "paused"
      || state.threadsStale || !state.allThreadsStopped || state.exclusiveStepTarget || state.nativeStepTarget || state.nativeReleaseFailed
      || !selected || selected.state !== "paused" || !hasDebugSourceLine(state.frames[0])) {
      throw new Error("Select a stopped thread with a source line in a debugger session that supports one-thread Step");
    }
    set({ exclusiveStepTarget: { sessionKey, id: selected.id, name: selected.name }, exclusiveStepOutcome: null });
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("debug_step_thread_only", { sessionKey, threadId: selected.id, incarnation: selected.incarnation });
    } catch (error) {
      set({ exclusiveStepTarget: null, exclusiveStepOutcome: `Step This Thread Only failed: ${String(error)}` });
      throw error;
    }
  },
  releaseThreadHolds: async () => {
    const state = get();
    const sessionKey = state.threadSessionKey;
    if (!sessionKey || state.exclusiveNextSessionKey !== sessionKey || state.exclusiveMethod !== "experimentalManaged" || state.status !== "paused"
      || state.threadsStale || !state.allThreadsStopped || state.exclusiveStepTarget) {
      throw new Error("Pause all threads in a supported C# session before releasing holds");
    }
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("debug_release_thread_holds", { sessionKey });
  },
}));

// A session that starts or fails makes its log current. This follows the
// state, not start(), because the backend also starts sessions (LDI) and a
// restored window resumes one. Ending a session changes nothing.
useDebug.subscribe((state, previous) => {
  if ((debugIsActive(state.status) && !debugIsActive(previous.status))
    || (state.status === "error" && previous.status !== "error")) useDebug.setState({ outputTurn: claimOutput() });
});

export async function listenToDebug(): Promise<() => void> {
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  let disposed = false;
  let stopSerial = 0;
  const unlisten = await getCurrentWebviewWindow().listen<DebugEvent>("craidd:debug-state", (event) => {
    const message = event.payload;
    if (message.status === "target") {
      if (message.target) useDebug.setState({ target: message.target, attached: message.attached === true });
      return;
    }
    if (message.status === "module") {
      const item = message.module?.module;
      if (item) useDebug.setState((state) => ({ modules: [
        ...state.modules.filter((m) => String(m.id) !== String(item.id)),
        ...(message.module?.reason === "removed" ? [] : [item]),
      ].slice(-512) }));
      return;
    }
    if (message.status === "output") {
      useDebug.setState((state) => ({ output: appendOutput(state.output, message.text ?? "") }));
      return;
    }
    if (message.status === "capabilities") {
      useDebug.setState((state) => {
        if (!message.sessionKey || (state.threadSessionKey && state.threadSessionKey !== message.sessionKey)) return state;
        return { threadSessionKey: message.sessionKey,
          nativeSingleStepSessionKey: message.nativeSingleStep ? message.sessionKey : null,
          exclusiveNextSessionKey: message.exclusiveNext ? message.sessionKey : null,
          exclusiveMethod: message.exclusiveNext && message.exclusiveMethod !== "none" ? message.exclusiveMethod ?? null : null,
          threadLanguage: message.language ?? null };
      });
      return;
    }
    if (message.status === "nativeStepRejected") {
      useDebug.setState((state) => message.sessionKey === state.threadSessionKey
        ? { nativeStepTarget: null, nativeReleaseFailed: false, nativeCanRetryRelease: false,
          nativeStepOutcome: `One-thread Step failed: ${message.text ?? "LLDB rejected the request"}` }
        : state);
      return;
    }
    if (message.status === "nativeHoldsReleased") {
      useDebug.setState((state) => message.sessionKey === state.threadSessionKey
        ? { nativeStepTarget: null, nativeReleaseFailed: false, nativeCanRetryRelease: false } : state);
      return;
    }
    if (message.status === "nativeReleaseFailed") {
      useDebug.setState((state) => message.sessionKey === state.threadSessionKey
        ? { nativeStepTarget: null, nativeReleaseFailed: true, nativeCanRetryRelease: message.retryable === true,
          nativeStepOutcome: `Native hold release is unverified: ${message.text ?? "LLDB did not confirm release"}. ${message.retryable ? "Retry release or Stop." : "Stop this debugger session."}` }
        : state);
      return;
    }
    if (message.status === "exclusiveStepRejected") {
      useDebug.setState((state) => message.sessionKey === state.threadSessionKey
        ? { exclusiveStepTarget: null, exclusiveStepOutcome: `Step This Thread Only failed: ${message.text ?? "adapter rejected the request"}` }
        : state);
      return;
    }
    if (message.status === "exclusiveReleaseResult") {
      useDebug.setState((state) => message.sessionKey === state.threadSessionKey
        ? { exclusiveStepOutcome: message.success
          ? "Managed holds released. Continue resumes normal execution."
          : `Managed hold release failed: ${message.text ?? "adapter rejected the request"}. Stop the debugger if retry fails.` }
        : state);
      return;
    }
    if (message.status === "threads") {
      const receivedAt = performance.now();
      useDebug.setState((state) => ({
        threadSessionKey: message.sessionKey ?? state.threadSessionKey,
        threads: (message.threads ?? []).map((thread) => ({ ...thread, receivedAt })),
        completedThreads: message.completed ?? [],
        threadsStale: message.stale ?? false,
        allThreadsStopped: message.allThreadsStopped ?? false,
        selectedThreadId: state.selectedThreadId != null && (message.threads ?? []).some((thread) => thread.id === state.selectedThreadId)
          ? state.selectedThreadId : null,
        ...((state.selectedThreadId != null && !(message.threads ?? []).some((thread) => thread.id === state.selectedThreadId))
          ? { frames: [], variables: [], file: null, line: null } : {}),
      }));
      return;
    }
    if (message.status === "threadSelected") {
      if (message.sessionKey !== useDebug.getState().threadSessionKey) return;
      useDebug.setState({ selectedThreadId: message.threadId ?? null,
        selectionEpoch: message.selectionEpoch ?? 0, frames: [], variables: [], file: null, line: null,
        inspectionError: null });
      return;
    }
    if (message.status === "inspection") {
      const state = useDebug.getState();
      if (message.threadId !== state.selectedThreadId || message.selectionEpoch !== state.selectionEpoch
        || message.sessionKey !== state.threadSessionKey) return;
      const first = message.frames?.[0];
      useDebug.setState({
        ...(message.frames ? { frames: message.frames,
          file: hasDebugSourceLine(first) ? first?.source?.path ?? null : null,
          line: hasDebugSourceLine(first) ? first?.line ?? null : null } : {}),
        ...(message.variables ? { variables: message.variables } : {}),
        inspectionError: message.error ?? null,
      });
      if (hasDebugSourceLine(first) && first?.source?.path) {
        void revealDebugSource(first.source.path, first.line, 1, () => !disposed
          && useDebug.getState().selectedThreadId === message.threadId
          && useDebug.getState().selectionEpoch === message.selectionEpoch);
      }
      return;
    }
    if (message.status === "scopes") return;
    if (message.status === "variables") {
      useDebug.setState({ variables: message.variables ?? [] });
      return;
    }
    const active = message.status === "paused";
    const serial = ++stopSerial;
    useDebug.setState((state) => ({
      status: message.status as DebugStatus,
      reason: active ? message.nativeRouted ? "Paused in native code · inspect the paired Native window" : message.reason ?? state.reason : null,
      detail: !active ? null : message.detail === undefined ? state.detail : message.detail,
      file: active ? message.file ?? state.file : null,
      line: active ? message.line ?? state.line : null,
      frames: active ? message.frames ?? state.frames : [],
      variables: active ? state.variables : [],
      threads: ["terminated", "error", "building", "starting"].includes(message.status) ? [] : state.threads,
      completedThreads: ["terminated", "error", "building", "starting"].includes(message.status) ? [] : state.completedThreads,
      threadsStale: ["terminated", "error", "building", "starting"].includes(message.status) ? false : state.threadsStale,
      allThreadsStopped: ["terminated", "error", "building", "starting"].includes(message.status) ? false : state.allThreadsStopped,
      // LLDB capability arrives at initialize, before launch/configuration
      // finishes. A later "starting" update belongs to that same session.
      threadSessionKey: ["terminated", "error", "building"].includes(message.status) ? null : state.threadSessionKey,
      nativeSingleStepSessionKey: ["terminated", "error", "building"].includes(message.status) ? null : state.nativeSingleStepSessionKey,
      nativeStepTarget: ["terminated", "error", "building", "starting"].includes(message.status) ? null : state.nativeStepTarget,
      nativeReleaseFailed: ["terminated", "error", "building", "starting"].includes(message.status) ? false : state.nativeReleaseFailed,
      nativeCanRetryRelease: ["terminated", "error", "building", "starting"].includes(message.status) ? false : state.nativeCanRetryRelease,
      nativeStepOutcome: active && state.nativeStepTarget?.sessionKey === state.threadSessionKey
        && (message.reason === "step" || message.reason === "pause" || message.reason === "exception"
          || (message.reason === "breakpoint" && message.threadId === state.nativeStepTarget.id))
        ? message.threadId === state.nativeStepTarget.id && message.reason === "step"
          ? null
          : `One-thread Step requested ${state.nativeStepTarget.name} #${state.nativeStepTarget.id}, but stopped on #${message.threadId ?? "?"} (${message.reason ?? "stop"}).`
        : ["terminated", "error", "building", "starting"].includes(message.status) ? null : state.nativeStepOutcome,
      selectedThreadId: active ? message.threadId ?? state.selectedThreadId : null,
      inspectionError: null,
      exclusiveNextSessionKey: ["terminated", "error", "building"].includes(message.status) ? null : state.exclusiveNextSessionKey,
      exclusiveMethod: ["terminated", "error", "building"].includes(message.status) ? null : state.exclusiveMethod,
      threadLanguage: ["terminated", "error", "building"].includes(message.status) ? null : state.threadLanguage,
      exclusiveStepTarget: active || ["terminated", "error", "building", "starting"].includes(message.status)
        ? null : state.exclusiveStepTarget,
      exclusiveStepOutcome: active && state.exclusiveStepTarget?.sessionKey === state.threadSessionKey
        ? message.threadId === state.exclusiveStepTarget.id && message.reason === "step"
          ? null
          : `One-thread Step requested ${state.exclusiveStepTarget.name} #${state.exclusiveStepTarget.id}, but stopped on thread #${message.threadId ?? "?"} (${message.reason ?? "stop"}). Check Debug Output.`
        : ["terminated", "error", "building", "starting"].includes(message.status) ? null : state.exclusiveStepOutcome,
      output: message.text ? appendOutput(state.output, message.text) : state.output,
    }));
    if (message.status === "paused" && message.file && message.line && !message.nativeRouted) {
      void revealDebugSource(message.file, message.line, 1, () => !disposed && serial === stopSerial);
    }
  });
  return () => { disposed = true; unlisten(); };
}
