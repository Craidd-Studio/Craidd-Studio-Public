import { useState } from "react";
import { hasDebugSourceLine, useDebug } from "../../store/debugStore";
import { ALL_INSTANCES, activeIn, useBreakpoints } from "../../store/breakpointStore";
import { useSolution } from "../../store/solutionStore";
import { breakpointScopeLabel, useLinkedWindows, dispatchLinkedWindowCommand } from "../../store/linkedWindowsStore";
import LdiSessionCard from "./LdiSessionCard";
import { useNativeDebug } from "../../store/nativeDebugStore";
import { revealDebugSource } from "../../lib/debugSource";
import WatchSection from "./WatchSection";
import { VariableRow } from "./VariableTree";
import { refreshLdiBlues, useLdi } from "../../store/ldiStore";
import { NativeConfigChoiceNeeded, openNativeViewForBlue } from "../../lib/rustNativeGold";

export default function DebugSidebar() {
  const debug = useDebug();
  const points = useBreakpoints((state) => state.points);
  const windows = useLinkedWindows((state) => state.windows);
  const remote = useLinkedWindows((state) => state.windows.find((item) => item.windowLabel === state.viewedWindowLabel && item.windowLabel !== state.ownWindowLabel));
  const context = useNativeDebug((state) => state.context);
  const blues = useLdi((state) => state.blues);
  const native = !remote ? context : null;
  const [nativeChoice, setNativeChoice] = useState<NativeConfigChoiceNeeded | null>(null);
  const [nativeError, setNativeError] = useState<string | null>(null);
  const closedNativeBlue = blues.find((blue) => blue.mode === "live-native"
    && blue.originLabel === useLinkedWindows.getState().ownWindowLabel && !blue.unreachable
    && blue.warning?.includes("no longer open"));
  const pendingNativeBlue = blues.some((blue) => blue.mode === "live-native"
    && blue.originLabel === useLinkedWindows.getState().ownWindowLabel && !blue.unreachable
    && !blue.warning && blue.pendingRestart);
  const reopenNative = async (config?: string) => {
    if (!closedNativeBlue) return;
    setNativeError(null);
    try {
      await openNativeViewForBlue(closedNativeBlue, config);
      await refreshLdiBlues();
      setNativeChoice(null);
    } catch (error) {
      if (error instanceof NativeConfigChoiceNeeded && error.choices.length > 0) setNativeChoice(error);
      else setNativeError(String(error));
    }
  };
  const reveal = useSolution((state) => state.revealFile);
  const revealBreakpoint = async (file: string, line: number) => {
    if (!remote) { await reveal(file, line, 1); return; }
    await dispatchLinkedWindowCommand(remote.windowLabel, "reveal_file", JSON.stringify({ file, line }));
    await reveal(file, line, 1);
    if (useSolution.getState().tabs.some((tab) => tab.kind === "file" && tab.fileId === file)) {
      useLinkedWindows.getState().setRemoteEditing(true);
    }
  };
  const revealFrame = async (file: string, line: number) => {
    if (native && file.endsWith(".rs")) {
      await dispatchLinkedWindowCommand(native.originLabel, "reveal_debug_source", JSON.stringify({ file, line }));
      await useLinkedWindows.getState().selectWindow(native.originLabel);
      return;
    }
    if (!remote) { await revealDebugSource(file, line); return; }
    await dispatchLinkedWindowCommand(remote.windowLabel, "reveal_debug_source", JSON.stringify({ file, line }));
    useLinkedWindows.getState().setRemoteEditing(false);
  };
  const pausedLine = native?.line ?? (remote ? remote.pausedLine : debug.line);
  const frames = native?.frames ?? remote?.debugFrames ?? debug.frames;
  const variables = native?.variables ?? remote?.debugVariables ?? debug.variables;
  // The session that owns these frames: the Rust origin for native inspection,
  // the viewed window, or this window.
  const inspectTarget = native ? native.originLabel : remote?.windowLabel;
  const paused = (native?.status ?? (remote ? remote.status : debug.status)) === "paused";
  // Linked snapshots rebuild these arrays on every broadcast, so key on content.
  // Adapters may reuse frame IDs between stops; the visible values tell them apart.
  const snapshot = paused ? JSON.stringify([frames.map((frame) => [frame.id, frame.line]),
    variables.map((variable) => [variable.name, variable.value])]) : "running";
  const stopKey = `${inspectTarget ?? "own"}:${snapshot}`;
  // Every definition is listed with its owner; the viewed session arms only
  // its own and All instances definitions.
  const listedPoints = points;
  const viewedInstance = useLinkedWindows((state) => state.windows.find((item) => item.windowLabel === state.viewedWindowLabel)?.instanceId
    ?? state.ownInstanceId);
  const removeBreakpoint = async (file: string, line: number, scope: string) => {
    await useBreakpoints.getState().remove(file, line, scope);
  };
  return <div className="min-h-0 flex-1 w-full flex flex-col overflow-hidden text-xs">
    <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden scroll-thin overscroll-contain" tabIndex={0} aria-label="Debugger details">
      {debug.attached && debug.target && !remote && <section className="p-3 border-b border-zinc-700 bg-zinc-800/30">
        <div className="font-semibold">Attached · {debug.target.name}</div>
        <div className="mt-1 text-zinc-400">PID {debug.target.pid} · {debug.status}</div>
        <div className="mt-1 text-zinc-500 break-all">{debug.target.executable}</div>
        {["starting","running","paused","error"].includes(debug.status) && <button type="button" onClick={() => void debug.control("stop")} className="mt-2 rounded border border-zinc-600 px-2 py-1 hover:bg-zinc-800">Detach · keep running</button>}
        <details className="mt-3"><summary>Modules ({debug.modules.length})</summary><button type="button" className="my-2 rounded border border-zinc-600 px-2 py-1" onClick={()=>void debug.refreshModules()}>Refresh mapped modules</button><div className="space-y-2 mt-2">{debug.modules.map((module) => <div key={module.id} className="break-all"><div>{module.name ?? module.path ?? module.id}</div><div className="text-zinc-500">{module.symbolStatus ?? "Symbol status unavailable"}</div></div>)}</div></details>
      </section>}
      <LdiSessionCard />
      {closedNativeBlue && ["building", "starting", "running", "paused"].includes(debug.status) && <section className="border-b border-blue-900 bg-blue-950/20 p-3">
        <div className="font-semibold text-blue-300">Native view closed</div>
        <p className="mt-1 text-zinc-300">Rust Debug continues here with the same LLDB threads. Reopen the Native window to restore the separate view. Saved Blue breakpoints arm on the next Debug launch.</p>
        <button type="button" onClick={() => void reopenNative()} className="mt-2 rounded border border-blue-700 px-2 py-1 text-blue-300 hover:bg-blue-900/40">Reopen Native view</button>
        {nativeChoice && <div className="mt-2 rounded border border-zinc-700 bg-zinc-900 p-2">
          <p className="mb-1">Choose the Native Power Config:</p>
          {nativeChoice.choices.map((config) => <button key={config} type="button" onClick={() => void reopenNative(config)}
            className="block w-full rounded px-2 py-1 text-left text-blue-300 hover:bg-zinc-800">{config}</button>)}
        </div>}
        {nativeError && <p role="alert" className="mt-2 text-amber-300">{nativeError}</p>}
      </section>}
      {!closedNativeBlue && pendingNativeBlue && ["building", "starting", "running", "paused"].includes(debug.status) && <section className="border-b border-blue-900 bg-blue-950/20 p-3 text-blue-200">
        Native pairing changes are saved for the next launch. Stop this Rust Debug, then use Gold Debug to arm them in the Native view.
      </section>}
      {native && <section className="p-3 border-b border-blue-900 bg-blue-950/20">
        <div className="text-blue-300 font-semibold">Native debugging · Live Rust FFI</div>
        <div className="mt-1 font-mono">{native.nativeStop ? native.entryPoint : "Linked to the Rust debugger"}</div>
        <div className="mt-1 text-zinc-400">One Rust process and LLDB session. {native.nativeStop ? "Continue and Step operate that process. Step Out returns to Rust." : "Stop is available here throughout the session; native stepping appears at a verified C++ stop."}</div>
        <div className="mt-1 text-amber-300">Stop ends the owning Rust debug session; closing this window only detaches the view.</div>
      </section>}
      <section className="p-3 border-b border-zinc-800">
        <div className="text-zinc-500 uppercase text-[10px] tracking-wider mb-2">Session</div>
        <div className={remote?.status === "paused" || (!remote && debug.status === "paused") ? "text-amber-300" : "text-zinc-300"}>
          {native ? `Rust-owned native inspection · ${native.status}` : remote ? `${remote.selectedConfigName ?? remote.projectName} · ${remote.debugging ? remote.status : "not debugging"}` : debug.status}
        </div>
        {pausedLine && <div className="mt-1 text-zinc-400 truncate" title={remote?.activeFile?.path ?? debug.file ?? ""}>
          {(native?.file?.split("/").pop() ?? remote?.activeFile?.name ?? debug.file?.split("/").pop()) || "Source"}:{pausedLine}
        </div>}
        {(remote?.pauseReason ?? (!remote ? debug.reason : null)) &&
          <div className="mt-1 text-zinc-500">{remote?.pauseReason ?? [debug.reason, debug.detail].filter(Boolean).join(" · ")}</div>}
        {remote?.failureMessage && <div role="alert" className="mt-2 text-red-300 break-words">{remote.failureMessage}</div>}
      </section>
      {windows.length > 1 && <section className="p-3 border-b border-zinc-800">
        <div className="text-zinc-500 uppercase text-[10px] tracking-wider mb-2">Solution windows · debug ownership</div>
        {windows.map((item) => <div key={item.windowLabel} className="flex gap-2 py-0.5 text-zinc-400">
          <span className="min-w-0 flex-1 truncate" title={item.projectName}>{item.selectedConfigName ?? item.projectName} · CS{item.windowId}</span>
          <span className={item.debugging && item.status === "paused" ? "text-amber-300" : "text-zinc-500"}>
            {native?.partnerLabel === item.windowLabel ? `Rust link · ${native.status}` : item.debugging ? item.status : item.ldiRole === "native-library" ? "library · no process" : "not debugging"}
          </span>
        </div>)}
      </section>}
      {frames.length > 0 && <section className="p-3 border-b border-zinc-800">
        <div className="text-zinc-500 uppercase text-[10px] tracking-wider mb-2">Call stack</div>
        {frames.map((frame) => <button key={frame.id} type="button" disabled={!hasDebugSourceLine(frame)} onClick={() => frame.source?.path && void revealFrame(frame.source.path, frame.line)
          .catch((error) => alert(`Could not open frame: ${String(error)}`))}
          className="block w-full text-left px-1 py-1 rounded enabled:hover:bg-zinc-800 disabled:cursor-default truncate" title={hasDebugSourceLine(frame) ? frame.source?.path : "No source file is available for this frame"}>
          <span className="text-zinc-200">{frame.name}</span><span className="ml-1 text-zinc-500">{frame.source?.name}:{frame.line}</span>
        </button>)}
      </section>}
      <WatchSection targetLabel={inspectTarget} frameId={frames[0]?.id} paused={paused} stopKey={stopKey} />
      {variables.length > 0 && <section className="p-3 border-b border-zinc-800">
        <div className="text-zinc-500 uppercase text-[10px] tracking-wider mb-2">Variables</div>
        {variables.map((variable, index) => <VariableRow key={`${variable.name}-${index}`}
          item={{ ...variable, variablesReference: paused ? variable.variablesReference ?? 0 : 0 }}
          targetLabel={inspectTarget} stopKey={stopKey} />)}
      </section>}
      {paused && !native && !remote && variables.length === 0 && debug.inspectionError && <section className="p-3 border-b border-zinc-800">
        <div className="text-zinc-500 uppercase text-[10px] tracking-wider mb-2">Variables</div>
        <div className="text-zinc-400 break-words">{debug.inspectionError}</div>
      </section>}

      <section className="p-3">
        <div className="text-zinc-500 uppercase text-[10px] tracking-wider mb-2">Breakpoints · {listedPoints.length}</div>
        <div className="text-zinc-500 mb-2">Each breakpoint stops only the session it belongs to, or every session when set to All instances. The editor shows only the viewed session's breakpoints; outlined entries here belong to another session. Click a marker to remove it, or the filename to open it.</div>
        {listedPoints.length ? listedPoints.map((point) => <div key={point.file + ":" + point.line + ":" + point.scope}
          className="flex items-center gap-1 rounded hover:bg-zinc-800">
          <button type="button" onClick={() => void removeBreakpoint(point.file, point.line, point.scope)
            .catch((error) => alert("Could not remove breakpoint: " + String(error)))}
            aria-label={"Remove breakpoint at " + point.file + ":" + point.line + " for " + breakpointScopeLabel(point.scope)}
            title="Remove breakpoint"
            className="w-6 h-6 shrink-0 flex items-center justify-center">
            <span aria-hidden="true" className={"w-2.5 h-2.5 rounded-full " + (activeIn(point, viewedInstance)
              ? "bg-red-500" : "border-2 border-red-500 opacity-50")} />
          </button>
          <button type="button" onClick={() => void revealBreakpoint(point.file, point.line)
            .catch((error) => alert("Could not open breakpoint: " + String(error)))}
            className="min-w-0 flex-1 text-left py-1 pr-1 truncate text-zinc-300"
            title={"Open " + point.file + ":" + point.line}>
            {point.file.split("/").pop()}:{point.line}
          </button>
          <select aria-label={"Sessions for breakpoint at " + point.file + ":" + point.line} value={point.scope}
            title="Which linked sessions stop here"
            onChange={(event) => void useBreakpoints.getState().setScope(point.file, point.line, point.scope, event.target.value)
              .catch((error) => alert("Could not change breakpoint scope: " + String(error)))}
            className="max-w-24 shrink-0 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-[10px] text-zinc-300">
            <option value={ALL_INSTANCES}>All instances</option>
            {windows.map((item) => <option key={item.instanceId} value={item.instanceId}>CS{item.windowId}</option>)}
            {point.scope !== ALL_INSTANCES && !windows.some((item) => item.instanceId === point.scope)
              && <option value={point.scope}>{breakpointScopeLabel(point.scope)}</option>}
          </select>
        </div>) : <div className="text-zinc-600">Click the editor gutter to add one.</div>}
      </section>
    </div>
  </div>;
}
