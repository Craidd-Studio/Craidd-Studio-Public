import { useEffect, useMemo, useRef, useState } from "react";
import type { LinkedMember } from "../../store/linkedWindowsStore";
import { dispatchLinkedWindowCommand, useLinkedWindows, viewedBreakpointTarget } from "../../store/linkedWindowsStore";
import { activeIn, useBreakpoints } from "../../store/breakpointStore";
import { useSolution } from "../../store/solutionStore";
import { useLdi } from "../../store/ldiStore";
import BreakpointMenu from "../editor/BreakpointMenu";

const LINE_HEIGHT = 20;
const OVERSCAN = 16;

// A remote window is a source preview. Reusing a second Monaco instance here
// made context switches recreate WebKit editor surfaces on every selection.
export function RemoteEditorPane({ context }: { context: LinkedMember }) {
  const configName = context.selectedConfigName ?? context.projectName;
  const file = context.activeFile;
  const fileIsDirty = Boolean(file?.dirty || context.tabs.some((tab) => tab.path === file?.path && tab.dirty));
  const points = useBreakpoints((state) => state.points);
  const ldiSession = useLdi((state) => state.session);
  const solution = useSolution((state) => state.solution);
  const rootPath = useSolution((state) => state.rootPath);
  const [breakpointMenu, setBreakpointMenu] = useState<{ x: number; y: number; line: number } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const previewedLdiTokenRef = useRef<string | null>(null);
  const lines = useMemo(() => file?.content.split("\n") ?? [], [file?.content]);
  // This pane previews `context`'s session: only its own and All instances
  // definitions are armed there; other sessions' definitions are inactive.
  const markerLines = useMemo(() => {
    const lines = new Map<number, boolean>();
    for (const point of points.filter((item) => item.file === file?.path)) {
      lines.set(point.line, (lines.get(point.line) ?? false) || activeIn(point, context.instanceId));
    }
    return lines;
  }, [points, file?.path, context.instanceId]);
  const projectPoints = useMemo(() => {
    const configs = [...(solution?.inferredConfigs ?? []), ...(solution?.configs ?? [])];
    const selected = configs.find((item) => item.name === context.selectedConfigName);
    const project = solution?.projects.find((item) => item.path === selected?.target);
    if (!project || !rootPath) return [];
    const base = project.folder.startsWith("/") ? project.folder.replace(/\/+$/, "")
      : project.folder === "." || project.folder === "" ? rootPath.replace(/\/+$/, "")
        : `${rootPath.replace(/\/+$/, "")}/${project.folder.replace(/^\/+|\/+$/g, "")}`;
    return points.filter((point, index, all) => activeIn(point, context.instanceId)
      && (point.file === base || point.file.startsWith(base + "/"))
      && all.findIndex((other) => other.file === point.file && other.line === point.line
        && activeIn(other, context.instanceId)) === index);
  }, [points, solution, rootPath, context.selectedConfigName]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setHeight(node.clientHeight));
    observer.observe(node);
    setHeight(node.clientHeight);
    return () => observer.disconnect();
  }, [file?.path]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const top = context.pausedLine ? Math.max(0, (context.pausedLine - 5) * LINE_HEIGHT) : 0;
    node.scrollTop = top;
    setScrollTop(top);
  }, [file?.path, context.pausedLine]);

  // A new Blue hit identifies B's native source before B's debugger has
  // stopped there. Hidden windows may still have an unrelated old tab open;
  // show the selected native source once per call, then leave navigation to
  // the developer (and to the debugger's later pause event).
  useEffect(() => {
    if (!ldiSession?.held || ldiSession.partnerLabel !== context.windowLabel
      || !ldiSession.nativeFile || ["armed", "checking-stop", "stopped"].includes(ldiSession.phase)
      || previewedLdiTokenRef.current === ldiSession.token) return;
    previewedLdiTokenRef.current = ldiSession.token;
    if (file?.path === ldiSession.nativeFile) return;
    void dispatchLinkedWindowCommand(context.windowLabel, "reveal_file", JSON.stringify({
      file: ldiSession.nativeFile, line: ldiSession.nativeLine,
    })).catch((error) => console.warn("[LDI] Could not preview the native source:", error));
  }, [context.windowLabel, file?.path, ldiSession]);

  const first = Math.max(0, Math.floor(scrollTop / LINE_HEIGHT) - OVERSCAN);
  const last = Math.min(lines.length, Math.ceil((scrollTop + height) / LINE_HEIGHT) + OVERSCAN);
  const visibleLines = lines.slice(first, last);
  const editHere = async (path: string, line = 1) => {
    if ((file?.path === path && file.dirty) || context.tabs.some((tab) => tab.path === path && tab.dirty)) {
      throw new Error("Save this file in its owning window before editing it here.");
    }
    await useSolution.getState().revealFile(path, line === 1 && context.pausedLine && file?.path === path ? context.pausedLine : line, 1);
    if (useSolution.getState().tabs.some((tab) => tab.kind === "file" && tab.fileId === path)) {
      useLinkedWindows.getState().setRemoteEditing(true);
    }
  };

  return <div className="flex-1 flex flex-col min-h-0 editor-surface bg-editor-bg">
    <div className="h-7 shrink-0 flex items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-3 text-[11px]">
      <span className="text-blue-300 truncate" title={context.projectName}>Viewing {configName}</span>
      <span className="text-zinc-500 shrink-0" title="Solid markers stop this session; outlined markers belong to another session">This session's breakpoints</span>
      {file ? <button type="button" onClick={() => void editHere(file.path).catch((error) => alert(`Could not open file: ${String(error)}`))}
        disabled={fileIsDirty}
        title={fileIsDirty ? "Save this file in its owning window before opening another editable copy" : "Edit in this window while controlling the hidden process"}
        className="ml-auto shrink-0 text-blue-300 hover:text-blue-100 disabled:text-zinc-500 disabled:cursor-default">
        {fileIsDirty ? "Unsaved in owning window" : "Edit here ↗"}
      </button> : <span className="ml-auto shrink-0 text-zinc-500">Choose a file in Solution Explorer to edit</span>}
    </div>
    {projectPoints.length > 0 && <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto border-b border-zinc-800 bg-zinc-900/60 px-3 py-1 text-[11px]">
      <span className="shrink-0 text-zinc-500">Red in this project</span>
      {projectPoints.slice(0, 8).map((point) => <button key={`${point.file}:${point.line}`} type="button"
        title={`${point.file}:${point.line} · click to preview, double-click to edit here`}
        onClick={() => void dispatchLinkedWindowCommand(context.windowLabel, "reveal_file", JSON.stringify({ file: point.file, line: point.line }))
          .catch((error) => alert(`Could not preview breakpoint: ${String(error)}`))}
        onDoubleClick={() => void editHere(point.file, point.line).catch((error) => alert(`Could not edit breakpoint: ${String(error)}`))}
        className="shrink-0 rounded px-1.5 py-0.5 text-red-300 hover:bg-zinc-800">
        ● {point.file.split("/").pop()}:{point.line}</button>)}
      {projectPoints.length > 8 && <span className="shrink-0 text-zinc-500">+{projectPoints.length - 8} more in Debug</span>}
    </div>}
    <div className="h-9 shrink-0 flex items-stretch overflow-x-auto border-b border-zinc-800 bg-zinc-900/70 text-xs">
      {context.tabs.map((tab) => <button key={tab.path} type="button"
        onClick={() => void dispatchLinkedWindowCommand(context.windowLabel, "select_tab", tab.path)}
        onDoubleClick={() => void editHere(tab.path).catch((error) => alert(`Could not open file: ${String(error)}`))}
        title={`${tab.path} · double-click to edit here`}
        className={"px-3 shrink-0 border-r border-zinc-800 hover:bg-zinc-800 " +
          (tab.path === file?.path ? "bg-editor-bg text-zinc-100 border-t-2 border-t-blue-500" : "text-zinc-400")}
      >{tab.name}{tab.dirty && <span className="text-amber-400 ml-2">●</span>}</button>)}
      {context.tabs.length === 0 && <span className="self-center px-3 text-zinc-500">No tabs open</span>}
    </div>
    {file ? <div ref={scrollRef} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      className="flex-1 min-h-0 overflow-auto font-mono text-[13px] leading-5" aria-label={`${file.name} source preview`}>
      <div className="relative min-w-full" style={{ height: lines.length * LINE_HEIGHT, width: "max-content" }}>
        {visibleLines.map((line, offset) => {
          const lineNumber = first + offset + 1;
          const marker = markerLines.has(lineNumber);
          const armed = markerLines.get(lineNumber) === true;
          const paused = context.pausedLine === lineNumber;
          return <div key={lineNumber} style={{ top: (lineNumber - 1) * LINE_HEIGHT, height: LINE_HEIGHT }}
            onDoubleClick={() => void editHere(file.path, lineNumber).catch((error) => alert(`Could not edit file: ${String(error)}`))}
            title="Double-click to edit this line here"
            className={"absolute left-0 flex min-w-full whitespace-pre " + (paused ? "bg-amber-500/20" : armed ? "bg-red-950/20" : "")}
          >
            <button type="button" title={armed ? `Remove breakpoint at line ${lineNumber}`
              : marker ? `Another session's breakpoint · add one for this session at line ${lineNumber}`
              : `Add breakpoint at line ${lineNumber}`}
              onClick={() => void useBreakpoints.getState().toggle(file.path, lineNumber,
                { ...viewedBreakpointTarget(), instanceId: context.instanceId })
                .catch((error) => alert(`Breakpoint failed: ${String(error)}`))}
              onContextMenu={(event) => { event.preventDefault(); setBreakpointMenu({ x: event.clientX, y: event.clientY, line: lineNumber }); }}
              className="sticky left-0 z-10 w-14 shrink-0 bg-editor-bg/95 pr-2 text-right text-zinc-600 hover:text-zinc-300"
            >{marker && <span className={"inline-block mr-2 h-2.5 w-2.5 rounded-full " + (armed ? "bg-red-500" : "border-2 border-red-500 opacity-50")} />}{lineNumber}</button>
            <code className="block pr-5 text-zinc-300">{line || " "}</code>
          </div>;
        })}
      </div>
    </div> : <div className="flex-1 flex items-center justify-center text-zinc-500 text-sm">No tab is open in the hidden window. Choose a file in Solution Explorer to edit it here.</div>}
    {file?.truncated && <div className="px-3 py-1 text-[11px] border-t border-zinc-800 text-zinc-500">Preview is limited to the first 80 KB. Edit here to open the complete saved file.</div>}
    {breakpointMenu && file && <BreakpointMenu file={file.path} line={breakpointMenu.line}
      x={breakpointMenu.x} y={breakpointMenu.y}
      onClose={() => setBreakpointMenu(null)} />}
  </div>;
}

export function RemoteOutputPanel({ context }: { context: LinkedMember }) {
  const allProblems = useLinkedWindows((state) => state.problems);
  const problems = useMemo(() => allProblems.filter((item) => item.windowLabel === context.windowLabel),
    [allProblems, context.windowLabel]);
  return <div className="h-full flex flex-col bg-zinc-950 border-t border-zinc-800 text-xs">
    <div className="h-8 shrink-0 flex items-center gap-3 px-3 border-b border-zinc-800 bg-zinc-900 text-zinc-400">
      <span title={context.projectName}>Output · {context.selectedConfigName ?? context.projectName}</span><span>{context.status}</span>
      {problems.length > 0 && <span className="text-red-400">{problems.length} problems</span>}
    </div>
    <pre className="flex-1 overflow-auto p-3 whitespace-pre-wrap font-mono text-zinc-300">{context.output || "No output yet."}</pre>
  </div>;
}
