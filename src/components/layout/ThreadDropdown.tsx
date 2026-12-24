import { useEffect, useRef, useState } from "react";
import { hasDebugSourceLine, useDebug } from "../../store/debugStore";
import type { DebugThread } from "../../store/debugStore";
import { useLdi } from "../../store/ldiStore";
import { useLinkedWindows } from "../../store/linkedWindowsStore";

interface PartnerThreads {
  token: string;
  partnerLabel: string;
  sessionKey: string;
  selectedThreadId: number | null;
  threads: DebugThread[];
  stale: boolean;
}

function elapsed(ms: number): string {
  return ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function lacksDescriptiveName(thread: DebugThread): boolean {
  const name = thread.name.trim().replace(/^<(.+)>$/, "$1").trim().toLowerCase();
  return /^(?:no name(?:d)?(?: thread)?|unnamed(?: thread)?)$/.test(name)
    || name === `thread ${thread.id}`;
}

/** The thread choice belongs to the execution controls; stacks and locals
 * remain in the Debug panel after a thread is selected. */
/** The Tauri adapter numbers an app's windows from here, above every operating-system thread. */
const isWindow = (thread: DebugThread) => thread.id > 2 ** 50;

export default function ThreadDropdown() {
  const threads = useDebug((state) => state.threads);
  const completed = useDebug((state) => state.completedThreads);
  const sessionKey = useDebug((state) => state.threadSessionKey);
  const nativeSingleStepSessionKey = useDebug((state) => state.nativeSingleStepSessionKey);
  const nativeStepTarget = useDebug((state) => state.nativeStepTarget);
  const nativeStepOutcome = useDebug((state) => state.nativeStepOutcome);
  const nativeReleaseFailed = useDebug((state) => state.nativeReleaseFailed);
  const nativeCanRetryRelease = useDebug((state) => state.nativeCanRetryRelease);
  const allThreadsStopped = useDebug((state) => state.allThreadsStopped);
  const selectedId = useDebug((state) => state.selectedThreadId);
  const frames = useDebug((state) => state.frames);
  const stale = useDebug((state) => state.threadsStale);
  const inspectionError = useDebug((state) => state.inspectionError);
  const exclusiveNextSessionKey = useDebug((state) => state.exclusiveNextSessionKey);
  const exclusiveMethod = useDebug((state) => state.exclusiveMethod);
  const exclusiveStepTarget = useDebug((state) => state.exclusiveStepTarget);
  const exclusiveStepOutcome = useDebug((state) => state.exclusiveStepOutcome);
  const selectThread = useDebug((state) => state.selectThread);
  const pauseWindow = useDebug((state) => state.pauseWindow);
  const refreshThreads = useDebug((state) => state.refreshThreads);
  const ldi = useLdi((state) => state.session);
  const ownLabel = useLinkedWindows((state) => state.ownWindowLabel);
  const linkedWindows = useLinkedWindows((state) => state.windows);
  const selectWindow = useLinkedWindows((state) => state.selectWindow);
  const partner = ldi?.held && ldi.originLabel === ownLabel
    ? linkedWindows.find((item) => item.windowLabel === ldi.partnerLabel) : null;
  const nativeReproduction = Boolean(ldi?.held && ldi.partnerLabel === ownLabel);
  const priorSession = useRef<string | null>(null);
  const [open, setOpen] = useState(false);
  const [showUnnamed, setShowUnnamed] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [now, setNow] = useState(() => performance.now());
  const [partnerThreads, setPartnerThreads] = useState<PartnerThreads | null>(null);
  const [partnerError, setPartnerError] = useState<string | null>(null);

  useEffect(() => {
    if (priorSession.current !== sessionKey) {
      priorSession.current = sessionKey;
      setOpen(false);
      setShowUnnamed(false);
      setShowCompleted(false);
    }
    if (!sessionKey) return;
    setNow(performance.now());
  }, [threads, sessionKey]);

  useEffect(() => {
    if (!open || !sessionKey) return;
    void refreshThreads().catch((error) => console.error("Could not refresh debugger threads:", error));
    const refresh = window.setInterval(() => {
      void refreshThreads().catch((error) => console.error("Could not refresh debugger threads:", error));
    }, 2000);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && document.hasFocus()) {
        setNow(performance.now());
      }
    }, 200);
    return () => { window.clearInterval(timer); window.clearInterval(refresh); };
  }, [open, refreshThreads, sessionKey]);

  useEffect(() => {
    if (!open || !partner || !ldi?.held) return;
    const token = ldi.token;
    let disposed = false;
    let pending = false;
    setPartnerThreads(null);
    setPartnerError(null);
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const snapshot = await invoke<Omit<PartnerThreads, "token">>("debug_ldi_partner_threads", { token });
        if (!disposed && useLdi.getState().session?.token === token) {
          setPartnerThreads({ ...snapshot, token });
          setPartnerError(null);
        }
      } catch (error) {
        if (!disposed) setPartnerError(String(error));
      } finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [open, partner?.windowLabel, ldi?.held, ldi?.phase, ldi?.token]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  if (!sessionKey && !partner) return null;
  const activePartnerThreads = ldi?.phase === "native" && partnerThreads && partnerThreads.token === ldi?.token
    && partnerThreads.partnerLabel === partner?.windowLabel ? partnerThreads : null;
  const partnerStatus = partner?.status === "paused" && partner.pauseReason === "exception"
    ? "exception" : partner?.status ?? "waiting";
  const partnerColor = partnerStatus === "exception" || partnerStatus === "error" ? "text-red-300"
    : partnerStatus === "paused" ? "text-amber-300" : "text-zinc-400";
  const hasException = threads.some((thread) => thread.state === "paused" && thread.reason === "exception");
  const hasPause = threads.some((thread) => thread.state === "paused");
  const triggerColor = hasException ? "text-red-300" : hasPause ? "text-amber-300" : "text-zinc-300";
  const focused = threads.find((thread) => thread.id === selectedId);
  const focusLabel = focused && (lacksDescriptiveName(focused) ? `Thread #${focused.id}` : focused.name);
  const originThread = threads.find((thread) => thread.id === ldi?.originThreadId);
  const originLabel = originThread && !lacksDescriptiveName(originThread)
    ? `${originThread.name} #${originThread.id}` : `thread #${ldi?.originThreadId ?? "?"}`;
  const remoteOriginLabel = ldi?.originThreadName
    ? `${ldi.originThreadName} #${ldi.originThreadId}` : `thread #${ldi?.originThreadId ?? "?"}`;
  const others = threads.filter((thread) => thread.id !== selectedId);
  const otherStops = others.filter((thread) => thread.state === "paused" && thread.reason);
  const remaining = others.filter((thread) => !otherStops.includes(thread));
  const named = remaining.filter((thread) => !lacksDescriptiveName(thread));
  const unnamed = remaining.filter(lacksDescriptiveName);
  const renderThread = (thread: DebugThread) => {
    const paused = thread.state === "paused";
    const exception = paused && thread.reason === "exception";
    const color = exception ? "text-red-300" : paused ? "text-amber-300" : "text-zinc-500";
    const sinceSnapshot = Math.max(0, now - (thread.receivedAt ?? now));
    const observedFor = elapsed(thread.observedMs + sinceSnapshot);
    const ranFor = elapsed(thread.ranMs + (thread.state === "running" ? sinceSnapshot : 0));
    const duration = thread.runObserved ? `ran for ${ranFor}`
      : paused ? "running time unavailable" : `observed for ${observedFor}`;
    const heldOrigin = Boolean(ldi?.held && ldi.originLabel === ownLabel && thread.id === ldi.originThreadId);
    const pausable = !paused && isWindow(thread);
    return <button key={thread.id} type="button" disabled={(!paused && !pausable) || Boolean(nativeStepTarget || exclusiveStepTarget) || nativeReleaseFailed}
      onClick={() => void (pausable ? pauseWindow : selectThread)(thread.id).catch((error) => alert(`Could not ${pausable ? "pause" : "inspect"} thread: ${String(error)}`))}
      className={`block w-full text-left rounded px-1.5 py-1 ${paused || pausable ? "hover:bg-zinc-800" : "cursor-default opacity-75"} ${selectedId === thread.id ? "bg-zinc-800" : ""}`}
      aria-label={`${thread.name}, ID ${thread.id}, ${exception ? "exception, paused" : thread.state} ${duration}${paused ? ", inspect" : pausable ? ", pause this window" : ", pause to inspect"}`}>
      <span className="block truncate text-zinc-200">{thread.name} <span className="text-zinc-500">#{thread.id}</span></span>
      {heldOrigin && <span className="text-blue-300">LDI origin · held call</span>}
      <span className={color}>{exception ? "● exception · paused" : paused ? "● paused" : pausable ? `${thread.state} · click to pause` : thread.state}</span>
      <span className="ml-2 text-zinc-500" title={thread.runObserved
        ? `Cumulative debugger-observed running time, excluding pauses; not CPU time. Total observed for ${observedFor}.`
        : `The debugger has not established a running interval for this thread. Total observed for ${observedFor}.`}>· {duration}</span>
    </button>;
  };

  return <div className="relative shrink-0">
    <button type="button" aria-label={focusLabel ? `Inspection focus ${focusLabel}, ${threads.length} threads` : `Threads, ${threads.length} reported`}
      title={focusLabel ? `${focused?.name} #${focused?.id} · ${threads.length} threads` : `${threads.length} reported threads`}
      aria-expanded={open}
      aria-haspopup="dialog" onClick={() => setOpen((value) => !value)}
      className={`h-7 rounded px-2 flex items-center gap-1.5 hover:bg-zinc-800 ${triggerColor}`}>
      {focusLabel ? <>
        <span className="max-w-[130px] truncate">{focusLabel}</span>
        <span className="whitespace-nowrap text-zinc-400">· {threads.length} threads</span>
      </> : <span>Threads ({threads.length})</span>}
      {partner && <span className={`max-w-[90px] truncate border-l border-zinc-700 pl-1.5 ${partnerColor}`} title={`Linked native window: ${partnerStatus}`}>
        B {partnerStatus}
      </span>}
      {nativeReproduction && <span className="max-w-[130px] truncate border-l border-zinc-700 pl-1.5 text-blue-300"
        title={`LDI reproduction from A ${remoteOriginLabel}`}>From A: {ldi?.originThreadName ?? `#${ldi?.originThreadId ?? "?"}`}</span>}
      <span aria-hidden="true" className="text-zinc-500">▾</span>
    </button>
    {open && <>
      <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
      <div role="dialog" aria-label="Threads in this debugger session"
        className="absolute top-full left-0 mt-1 w-[320px] max-h-[min(60vh,440px)] overflow-y-auto rounded border border-zinc-700 bg-zinc-900 shadow-2xl z-50 p-2 text-xs">
        <div className="px-1 pb-2 text-zinc-500">{sessionKey && nativeSingleStepSessionKey === sessionKey
          ? "Select a paused thread to inspect it. ⇥ requests one native-thread Step Over on this experimental LLDB-DAP path. Continue and ordinary Step may resume other threads."
          : sessionKey && exclusiveNextSessionKey === sessionKey
            ? "Select a paused thread to inspect it. ⇥ requests one selected-thread Step Over from this debugger. Continue and ordinary Step may resume other threads."
          : "Select a paused thread to inspect it. Step targets that thread when its current instruction has a source line. This debugger can resume all threads, so another worker may hit a breakpoint first."}</div>
        {nativeStepTarget?.sessionKey === sessionKey &&
          <div role="status" className="px-1 pb-2 text-amber-300">Stepping {nativeStepTarget.name} #{nativeStepTarget.id}. If another thread stopped first or the step blocks, use Pause or Stop to recover.</div>}
        {nativeStepOutcome && !nativeStepTarget &&
          <div role="status" className="px-1 pb-2 text-zinc-400">{nativeStepOutcome}</div>}
        {exclusiveStepTarget?.sessionKey === sessionKey &&
          <div role="status" className="px-1 pb-2 text-amber-300">Stepping {exclusiveStepTarget.name} #{exclusiveStepTarget.id} only; waiting for the next stop. Use Pause or Stop if it blocks.</div>}
        {exclusiveStepOutcome && !exclusiveStepTarget &&
          <div role="status" className="px-1 pb-2 text-zinc-400">{exclusiveStepOutcome}</div>}
        {(nativeStepTarget || nativeCanRetryRelease) && sessionKey && nativeSingleStepSessionKey === sessionKey &&
          <button type="button" disabled={stale || !allThreadsStopped}
            onClick={() => void useDebug.getState().releaseNativeHolds().catch((error) => alert(`Could not release native holds: ${String(error)}`))}
            className="mb-2 w-full rounded border border-zinc-700 px-2 py-1 text-left text-zinc-300 hover:bg-zinc-800 disabled:opacity-40">
            {nativeCanRetryRelease ? "Retry native hold release" : "Release native holds"}
          </button>}
        {nativeReproduction && ldi && <div className="mb-2 rounded border border-blue-900/70 bg-blue-950/20 p-1.5 text-blue-300">
          LDI #{ldi.token} · B reproduces A {remoteOriginLabel}
          <div className="text-[10px] text-zinc-500 mt-1">These native threads belong to this reproduction. The original C# call remains held in A.</div>
        </div>}
        {partner && ldi && <div className="mb-2 rounded border border-blue-900/70 bg-blue-950/20 p-1.5">
          <div className="flex items-center justify-between gap-2 text-blue-300">
            <span className="truncate">LDI #{ldi.token} · native reproduction</span>
            <span className={`shrink-0 ${partnerColor}`}>{partnerStatus}</span>
          </div>
          <div className="text-zinc-500 mt-0.5">A {ldi.originThreadId > 0 ? originLabel : "origin thread"} held · B {partner.projectName}</div>
          {activePartnerThreads?.stale && <div className="text-amber-300 mt-1">Native thread list may be stale.</div>}
          {activePartnerThreads?.threads.length ? <div className="mt-1 space-y-0.5 max-h-40 overflow-y-auto" aria-label="Linked native threads">
            {activePartnerThreads.threads.map((thread) => <button key={`${activePartnerThreads.sessionKey}-${thread.incarnation}`}
              type="button" disabled={thread.state !== "paused"}
              onClick={() => {
                const token = ldi.token;
                void import("@tauri-apps/api/core").then(({ invoke }) =>
                  invoke("debug_select_ldi_partner_thread", { token, threadId: thread.id }))
                  .then(() => selectWindow(partner.windowLabel))
                  .then(() => setOpen(false))
                  .catch((error) => alert(`Could not inspect native thread: ${String(error)}`));
              }}
              className={`block w-full rounded px-1.5 py-1 text-left ${thread.state === "paused" ? "hover:bg-zinc-800" : "opacity-70 cursor-default"} ${activePartnerThreads.selectedThreadId === thread.id ? "bg-zinc-800" : ""}`}
              title={thread.state === "paused" ? "Inspect this thread in the native window" : "Pause this thread before inspecting its stack"}>
              <span className="text-zinc-200">{lacksDescriptiveName(thread) ? "Thread" : thread.name}</span>
              <span className="text-zinc-500"> #{thread.id}</span>
              <span className={thread.reason === "exception" ? "text-red-300" : thread.state === "paused" ? "text-amber-300" : "text-zinc-500"}>
                {` · ${thread.reason === "exception" ? "exception" : thread.state}`}
              </span>
            </button>)}
          </div> : <div className="text-zinc-500 mt-1">{partnerError ?? "Waiting for native threads."}</div>}
          <div className="text-[10px] text-zinc-500 mt-1">Select a paused B thread to inspect it in B. A’s held call stays the same.</div>
        </div>}
        {stale && <div role="status" className="px-1 pb-2 text-amber-300">Thread list may be stale; waiting for the debugger.</div>}
        {focused && frames.length > 0 && !hasDebugSourceLine(frames[0]) &&
          <div role="status" className="px-1 pb-2 text-amber-300">This thread is paused in runtime code without a source line. One-thread Step cannot start here. Continue to its next source breakpoint; other threads may run too.</div>}
        <div className="px-1.5 pb-1 text-[10px] uppercase tracking-wide text-zinc-500">This window · threads</div>
        <div className="space-y-1">
          {focused && <div>
            <div className="px-1.5 text-[10px] uppercase tracking-wide text-zinc-500">Inspection focus</div>
            {renderThread(focused)}
          </div>}
          {otherStops.map(renderThread)}
          {named.map(renderThread)}
          {unnamed.length > 0 && <div>
            <button type="button" aria-expanded={showUnnamed} onClick={() => setShowUnnamed((value) => !value)}
              className="w-full rounded px-1.5 py-1 text-left text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200">
              <span aria-hidden="true">{showUnnamed ? "▾" : "▸"}</span> Other threads · {unnamed.length} without descriptive names
            </button>
            {showUnnamed && <div className="pl-2 border-l border-zinc-700 ml-2 space-y-1" aria-label="Threads without descriptive names">
              {unnamed.map(renderThread)}
            </div>}
          </div>}
          {completed.length > 0 && <div>
            <button type="button" aria-expanded={showCompleted} onClick={() => setShowCompleted((value) => !value)}
              className="w-full rounded px-1.5 py-1 text-left text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200">
              <span aria-hidden="true">{showCompleted ? "▾" : "▸"}</span> Recently completed · {completed.length}
            </button>
            {showCompleted && <div className="pl-2 border-l border-zinc-700 ml-2 space-y-1" aria-label="Recently completed threads">
              {[...completed].reverse().map((thread) => <button key={`done-${thread.id}-${thread.incarnation}`} type="button" disabled
                title={`Total observed for ${elapsed(thread.observedMs)}. Running time excludes debugger-reported pauses and is not CPU time.`}
                className="block w-full text-left px-1.5 py-1 text-zinc-600">
                {thread.name} #{thread.id} · Completed · {thread.runObserved ? `ran for ${elapsed(thread.ranMs)}` : "running time unavailable"}
              </button>)}
            </div>}
          </div>}
          {threads.length === 0 && <div className="px-1.5 py-1 text-zinc-500">Waiting for threads from the debugger.</div>}
        </div>
        {inspectionError && <div role="alert" className="mt-2 px-1 text-red-300">{inspectionError}</div>}
        {sessionKey && exclusiveNextSessionKey === sessionKey && exclusiveMethod === "experimentalManaged" &&
          <details className="mt-2 border-t border-zinc-800 px-1 pt-2 text-zinc-500">
            <summary className="cursor-pointer">Recovery options</summary>
            <p className="my-1">Only use this if Debug Output reports that managed holds could not be released. The adapter normally releases them on a stop or Continue.</p>
            <button type="button" disabled={stale || !allThreadsStopped || Boolean(exclusiveStepTarget)
              || Boolean(ldi?.held && ldi.originLabel === ownLabel)}
              onClick={() => void useDebug.getState().releaseThreadHolds().catch((error) => alert(`Could not release managed holds: ${String(error)}`))}
              className="w-full rounded border border-zinc-700 px-2 py-1 text-left text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-default">
              Retry managed hold release
            </button>
          </details>}
      </div>
    </>}
  </div>;
}
