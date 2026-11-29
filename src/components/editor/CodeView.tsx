import { isFileTab } from "../../types/project";
import Editor from "@monaco-editor/react";
import type { Monaco } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSolution } from "../../store/solutionStore";
import { usePreferences } from "../../store/preferencesStore";
import { activeAt, useBreakpoints } from "../../store/breakpointStore";
import { getActiveEditor, setActiveEditor } from "../../lib/activeEditor";
import { useSplit } from "../../store/splitStore";
import { registerDebugHover } from "../../lib/debugHover";
import { breakpointScopeLabel, useLinkedWindows, viewedBreakpointTarget } from "../../store/linkedWindowsStore";
import type { Breakpoint } from "../../store/breakpointStore";
import { useDebug } from "../../store/debugStore";
import { useGold } from "../../store/goldStore";
import BreakpointMenu from "./BreakpointMenu";
import { CRAIDD_DARK_THEME, defineCraiddDarkTheme } from "../../lib/editorThemes";
import { listLdiCallSites, removeLdiBlue, setLdiBlue, setupLdiBlue, useLdi } from "../../store/ldiStore";
import type { LdiBlue, LdiCallSite } from "../../store/ldiStore";
import type { CraiddSolution } from "../../types/project";
import { useNativeDebug } from "../../store/nativeDebugStore";
import { attachMonaco } from "../../lib/lsp/bridge";
import { attachEditorSync, markCraiddEditor, type MonacoLike } from "../../lib/editorModelSync";
import { editorRouting } from "../../lib/editorRouting";

interface CallSiteCacheEntry {
  savedContent: string;
  selectionKey: string;
  solution: CraiddSolution | null;
  nativeSourceVersion: number;
  sites: LdiCallSite[];
}

function blueKey(blue: LdiBlue): string {
  return `${blue.file}\u0000${blue.line}\u0000${blue.originLabel}\u0000${blue.partnerLabel}`;
}

function breakpointDecorations(monaco: Monaco, points: Breakpoint[], file: string | null, pausedLine: number | null,
  callSites: LdiCallSite[], dirty: boolean, liveBlueLines: Map<string, number>, liveRedLines: Map<string, number>) {
  const blues = useLdi.getState().blues;
  const linked = useLinkedWindows.getState();
  const library = linked.windows.find((item) => item.windowLabel === linked.ownWindowLabel)?.ldiRole === "native-library"
    && /\.(c|cpp|cc|cxx|h|hpp|hh|hxx)$/.test(file ?? "");
  const managed = linked.windows.find((item) => item.ldiRole === "managed");
  const lines = [...new Set(points.filter((point) => point.file === file).map((point) => point.line))];
  // Definitions are shared by the solution; activation belongs to the session
  // this window views. Another session's definition is not drawn here (the
  // Breakpoints list shows every owner), but keeps an invisible decoration so
  // its line still follows edits and saves.
  const viewed = viewedBreakpointTarget().instanceId;
  return [...lines.map((line) => {
    const range = new monaco.Range(liveRedLines.get(`${file}:${line}`) ?? line, 1, liveRedLines.get(`${file}:${line}`) ?? line, 1);
    const own = file ? activeAt(points, file, line, viewed) : undefined;
    if (!own) return { range, options: {} };
    const condition = own.condition;
    const ownership = own.scope === "all" ? "All instances" : `${breakpointScopeLabel(own.scope)} only`;
    const pairedBlue = blues.some((blue) => blue.file === file && blue.line === line && blue.originLabel === linked.ownWindowLabel);
    const unmatchedLibrary = library && !blues.some((blue) => blue.nativePoints.some((point) => point.file === file && point.line === line));
    const reminder = unmatchedLibrary && !linked.windows.some((item) => item.ldiRole === "live-native")
      ? `LDI reminder: right-click the C# gutter in ${managed ? `CS${managed.windowId}` : "a linked managed window"} where this extern function is called (not defined), and choose Native Debugging Breakpoint. A red library marker alone does not launch a reproduction; use a .c/.cpp implementation, not a header prototype.`
      : `Breakpoint · line ${line} · ${ownership}`;
    return {
      range,
      options: {
        isWholeLine: false,
        glyphMarginClassName: pairedBlue ? undefined
          : unmatchedLibrary && !linked.windows.some((item) => item.ldiRole === "live-native") ? "craidd-breakpoint craidd-breakpoint-warning"
          : "craidd-breakpoint",
        glyphMarginHoverMessage: { value: `${reminder}${condition ? `\nCondition: ${condition}` : ""}` },
      },
    };
  }), ...blues.filter((blue) => blue.file === file && blue.originLabel === linked.ownWindowLabel).map((blue) => {
    const pairedRed = file ? activeAt(points, file, blue.line, viewed) : undefined;
    const unreachable = Boolean(blue.unreachable);
    const warning = [blue.warning, dirty ? "Unsaved edits: Blue still uses the last saved call site. Save to revalidate it." : null]
      .filter(Boolean).join("\n");
    return { range: new monaco.Range(liveBlueLines.get(blueKey(blue)) ?? blue.line, 1,
      liveBlueLines.get(blueKey(blue)) ?? blue.line, 1),
      options: { isWholeLine: false, glyphMarginClassName: `craidd-breakpoint craidd-breakpoint-blue${pairedRed ? " craidd-breakpoint-dual" : ""}${unreachable ? " craidd-breakpoint-unreachable" : warning || blue.pendingRestart ? " craidd-breakpoint-pending" : ""}`,
        glyphMarginHoverMessage: { value: (pairedRed ? `Red Breakpoint · line ${blue.line}${pairedRed.condition ? ` · Condition: ${pairedRed.condition}` : ""}\n` : "") + (unreachable
          ? `Native Blue · ${blue.entryPoint}. Unreachable under the selected Power Config: ${blue.unreachable}. The breakpoint stays here; choose a compatible Power Config to arm it. Left-click for options.`
          : warning ? `⚠ ${warning}` : blue.mode === "live-native"
          ? `Native Debugging Breakpoint → CS${blue.partnerWindowId} · ${blue.entryPoint}\nRust Gold Debug opens the Native view; White Debug in Rust also uses this shared LLDB session.`
          : `Native Debugging Breakpoint → CS${blue.partnerWindowId} · ${blue.entryPoint}${blue.condition ? `\nCondition: ${blue.condition}` : ""}\nB stops at ${blue.landing === "automatic-entry" ? "the native export entry (automatic)" : "the matching red breakpoint"}.\n\nGold Linked Debug only. ${blue.mode === "typed-interposer" ? "A advances to a pre-call native hold; B reproduces before A's real call." : "A remains at this stop until B finishes."}`)
          + (blue.pendingRestart ? `\n\nApplies after ${blue.mode === "live-native" ? "Rust Debug restarts" : "Gold Restart Debug"}. The running session keeps its original Blue bindings.` : "") } } };
  }), ...callSites.filter((site) => !lines.includes(site.line)
    && !blues.some((blue) => blue.file === file && blue.line === site.line && blue.originLabel === linked.ownWindowLabel))
    .map((site) => {
      const partners = linked.windows.filter((item) => item.ldiRole === "native-library"
        && (site.partnerLabels.includes(item.windowLabel)
          || (item.selectedConfigName !== null && site.configNames.includes(item.selectedConfigName))));
      const names = partners.map((item) => `CS${item.windowId}: ${item.selectedConfigName ?? item.projectName}`).join(", ");
      const needsWindow = partners.length === 0 && site.configNames.length > 0;
      const choices = site.configNames.join(", ");
      return { range: new monaco.Range(site.line, 1, site.line, 1), options: {
        isWholeLine: false, glyphMarginClassName: `craidd-breakpoint craidd-breakpoint-ghost-blue${needsWindow ? " craidd-breakpoint-ghost-needs-window" : ""}`,
        glyphMarginHoverMessage: { value: needsWindow
          ? `⚠ Select Native Power Config: ${choices}, where ${site.entryPoint} exists. ${site.configNames.length === 1 ? "Left-click to open the Native view and set Blue." : "Left-click to choose a Native configuration."} Right-click for other breakpoint options.`
          : `Set Native Debugging Breakpoint → ${names} (${site.entryPoint}). ${partners.length === 1 && site.configNames.length === 1 ? "Left-click to set it" : "Left-click to choose the partner"}; right-click for other breakpoint options. ${file?.endsWith(".rs") ? "Rust Gold Debug · shared native view." : "Gold Linked Debug only."}` },
      } };
    }), ...(pausedLine ? [{ range: new monaco.Range(pausedLine, 1, pausedLine, 1), options: { isWholeLine: true, className: "craidd-paused-line" } }] : [])];
}

function revealCurrentNavigation(instance: editor.IStandaloneCodeEditor) {
  const { navigation, activeFileId } = useSolution.getState();
  if (!navigation || navigation.fileId !== activeFileId || instance.getModel()?.uri.path !== activeFileId) return;
  const position = { lineNumber: navigation.line, column: navigation.column };
  instance.setPosition(position);
  instance.revealPositionInCenter(position);
  instance.focus();
}

function CodeView({ onReady }: { onReady?: (instance: editor.IStandaloneCodeEditor) => void }) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const decorationsRef = useRef<editor.IEditorDecorationsCollection | null>(null);
  const goldDecorationsRef = useRef<editor.IEditorDecorationsCollection | null>(null);
  const goldPoints = useGold(s => s.points);
  const trackedPointsRef = useRef<Breakpoint[]>([]);
  const trackedBluesRef = useRef<LdiBlue[]>([]);
  const callSitesRef = useRef<LdiCallSite[]>([]);
  const callSiteCacheRef = useRef(new Map<string, CallSiteCacheEntry>());
  const [breakpointMenu, setBreakpointMenu] = useState<{ x: number; y: number; line: number; markerKind?: "gold" | "debug" } | null>(null);
  const [callSites, setCallSites] = useState<LdiCallSite[]>([]);
  const [breakpointError, setBreakpointError] = useState<string | null>(null);
  const activeFileId = useSolution((s) => s.activeFileId);
  const activeReadOnly = useSolution((s) => s.tabs.filter(isFileTab).find((tab) => tab.fileId === s.activeFileId)?.readOnly ?? false);
  const activeDirty = useSolution((s) => s.tabs.filter(isFileTab).find((tab) => tab.fileId === s.activeFileId)?.dirty ?? false);
  const solution = useSolution((s) => s.solution);
  const savedContent = useSolution((s) => s.tabs.filter(isFileTab).find((tab) => tab.fileId === s.activeFileId)?.originalContent ?? "");
  const points = useBreakpoints((s) => s.points);
  const blues = useLdi((s) => s.blues);
  const nativeSourceVersion = useLdi((s) => s.nativeSourceVersion);
  const ldiSelectionKey = useLinkedWindows((s) => {
    const own = s.windows.find((item) => item.windowLabel === s.ownWindowLabel);
    return [own?.ldiRole ?? "", ...s.windows.filter((item) => item.ldiRole === "native-library")
      .map((item) => `${item.windowLabel}:${item.selectedConfigName ?? ""}:${item.selectedProfileName ?? ""}`)].join("|");
  });
  const remoteEditContext = useLinkedWindows((s) => s.remoteEditing
    ? s.windows.find((item) => item.windowLabel === s.viewedWindowLabel && item.windowLabel !== s.ownWindowLabel)
    : undefined);
  const debugStatus = useDebug((s) => s.status);
  const debugFile = useDebug((s) => s.file);
  const debugLine = useDebug((s) => s.line);
  const nativeContext = useNativeDebug((s) => s.context);
  const pausedLine = remoteEditContext
    ? remoteEditContext.status === "paused" && remoteEditContext.activeFile?.path === activeFileId ? remoteEditContext.pausedLine : null
    : nativeContext?.status === "paused" && nativeContext.file === activeFileId ? nativeContext.line
    : debugStatus === "paused" && debugFile === activeFileId ? debugLine : null;
  const navigation = useSolution((s) => s.navigation);
  // Monaco owns the live text while typing. The store still receives every
  // change for Save, but React only needs to rerender on a tab switch or a
  // disk reload (which changes originalContent).
  const active = useSolution.getState().tabs.filter(isFileTab).find((t) => t.fileId === activeFileId);

  useEffect(() => {
    const clear = () => { callSitesRef.current = []; setCallSites([]); };
    if (!activeFileId || !/\.(cs|rs)$/.test(activeFileId) || activeDirty) { clear(); return; }
    const linked = useLinkedWindows.getState();
    const role = linked.windows.find((item) => item.windowLabel === linked.ownWindowLabel)?.ldiRole;
    if (role !== (activeFileId.endsWith(".rs") ? "live-native" : "managed")) { clear(); return; }
    const cached = callSiteCacheRef.current.get(activeFileId);
    if (cached && cached.savedContent === savedContent && cached.selectionKey === ldiSelectionKey
      && cached.solution === solution && cached.nativeSourceVersion === nativeSourceVersion) {
      callSitesRef.current = cached.sites;
      setCallSites(cached.sites);
      return;
    }
    clear();
    const partners = linked.windows.filter((item) => item.ldiRole === "native-library").map((item) => item.windowLabel);
    let cancelled = false;
    void listLdiCallSites(activeFileId, partners).then((sites) => {
      if (cancelled) return;
      const cache = callSiteCacheRef.current;
      cache.delete(activeFileId);
      cache.set(activeFileId, { savedContent, selectionKey: ldiSelectionKey, solution, nativeSourceVersion, sites });
      if (cache.size > 8) cache.delete(cache.keys().next().value!);
      callSitesRef.current = sites;
      setCallSites(sites);
    }).catch((error) => console.warn("[LDI] Could not preview native call sites:", error));
    return () => { cancelled = true; };
  }, [activeFileId, activeDirty, savedContent, ldiSelectionKey, solution, nativeSourceVersion]);

  const wordWrap = usePreferences((s) => s.wordWrap);
  const fontSize = usePreferences((s) => s.fontSize);
  const tabSize = usePreferences((s) => s.tabSize);
  const theme = usePreferences((s) => s.theme);
  const options = useMemo(() => ({
    // Per path view, not per model (decision 50): a second view of the same file keeps its own editability.
    readOnly: activeReadOnly,
    readOnlyMessage: { value: "Read-only: opened by navigation from a language server. Craidd never saves it." },
    fontSize,
    tabSize,
    fontFamily: "'JetBrains Mono', 'Fira Code', Consolas, monospace",
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    renderLineHighlight: "line" as const,
    lineNumbers: "on" as const,
    glyphMargin: true,
    folding: true,
    automaticLayout: true,
    wordWrap: wordWrap ? "on" as const : "off" as const,
    padding: { top: 8, bottom: 8 },
  }), [fontSize, tabSize, wordWrap, activeReadOnly]);

  useEffect(() => {
    if (!navigation || navigation.fileId !== activeFileId) return;
    const frame = requestAnimationFrame(() => {
      const instance = editorRef.current;
      if (instance) revealCurrentNavigation(instance);
    });
    return () => cancelAnimationFrame(frame);
  }, [navigation, activeFileId]);

  // Monaco can mount after React has already run the effect for a newly
  // opened file. Read the latest stores at mount time, not render-time props,
  // so adopting a hidden session never paints its marker as another window.
  const refreshBreakpoints = useCallback(() => {
    const decorations = decorationsRef.current;
    const monaco = monacoRef.current;
    if (!decorations || !monaco) return;
    const file = useSolution.getState().activeFileId;
    const currentPoints = useBreakpoints.getState().points;
    const linked = useLinkedWindows.getState();
    const target = linked.remoteEditing ? linked.windows.find((item) => item.windowLabel === linked.viewedWindowLabel
      && item.windowLabel !== linked.ownWindowLabel) : null;
    const debug = useDebug.getState();
    const native = useNativeDebug.getState().context;
    const currentPausedLine = target
      ? target.status === "paused" && target.activeFile?.path === file ? target.pausedLine : null
      : native?.status === "paused" && native.file === file ? native.line
      : debug.status === "paused" && debug.file === file ? debug.line : null;
    const liveBlueLines = new Map<string, number>();
    const liveRedLines = new Map<string, number>();
    trackedPointsRef.current.forEach((point, index) => {
      const line = decorations.getRange(index)?.startLineNumber;
      if (line) liveRedLines.set(`${point.file}:${point.line}`, line);
    });
    trackedBluesRef.current.forEach((blue, index) => {
      const line = decorations.getRange(trackedPointsRef.current.length + index)?.startLineNumber;
      if (line) liveBlueLines.set(blueKey(blue), line);
    });
    trackedPointsRef.current = currentPoints.filter((point) => point.file === file)
      .filter((point, index, all) => all.findIndex((item) => item.line === point.line) === index);
    trackedBluesRef.current = useLdi.getState().blues.filter((blue) => blue.file === file && blue.originLabel === linked.ownWindowLabel);
    const dirty = useSolution.getState().tabs.filter(isFileTab).find((tab) => tab.fileId === file)?.dirty ?? false;
    decorations.set(breakpointDecorations(monaco, currentPoints, file, currentPausedLine, callSitesRef.current, dirty, liveBlueLines, liveRedLines));
  }, []);

  const refreshGold = useCallback(() => {
    const monaco=monacoRef.current;const instance=editorRef.current;if(!monaco||!instance)return;
    const file=useSolution.getState().activeFileId;
    const dirty=useSolution.getState().tabs.filter(isFileTab).find(t=>t.fileId===file)?.dirty;
    const points = useGold.getState().points.filter(p => p.file === file);
    // Reserve both lanes for the whole model so diamonds do not change sides
    // on lines without a red marker. Removing Gold also releases the extra lane.
    const lanes: editor.IModelDeltaDecoration[] = points.length
      ? [monaco.editor.GlyphMarginLane.Center, monaco.editor.GlyphMarginLane.Right].map(position => ({
        range: new monaco.Range(1, 1, instance.getModel()?.getLineCount() ?? 1, 1),
        options: { glyphMargin: { position }, glyphMarginClassName: "craidd-profile-lane" },
      })) : [];
    const glyphMargin = { position: monaco.editor.GlyphMarginLane.Right };
    goldDecorationsRef.current?.set([...lanes, ...points.flatMap(p => [
      {range:new monaco.Range(p.start,1,p.start,1),options:{glyphMargin,glyphMarginClassName:"craidd-gold-marker"+(dirty?" craidd-gold-stale":""),glyphMarginHoverMessage:{value:`Gold ${p.solo?"Solo":p.end?`Start → ${p.end}`:"Start · Awaiting End"} · prepared build required${dirty?" · unsaved edits: review lines":""}${p.condition?` · if ${p.condition}`:""}`}}},
      ...(p.end?[{range:new monaco.Range(p.end,1,p.end,1),options:{glyphMargin,glyphMarginClassName:"craidd-gold-marker craidd-gold-end"+(dirty?" craidd-gold-stale":""),glyphMarginHoverMessage:{value:`Gold End ← ${p.start} · prepared build required`}}}]:[])
    ])]);
  },[]);
  useEffect(()=>{refreshGold();},[refreshGold,goldPoints,activeDirty,activeFileId]);

  const viewedInstance = useLinkedWindows((s) => s.windows.find((item) => item.windowLabel === s.viewedWindowLabel)?.instanceId ?? s.ownInstanceId);
  useEffect(() => { refreshBreakpoints(); }, [refreshBreakpoints, points, blues, callSites, activeDirty, activeFileId, remoteEditContext?.windowLabel, viewedInstance, pausedLine]);

  useEffect(() => {
    const onSaved = (event: Event) => {
      const file = (event as CustomEvent<string>).detail;
      if (file !== useSolution.getState().activeFileId) return;
      const decorations = decorationsRef.current;
      if (!decorations) return;
      const moves = trackedPointsRef.current.flatMap((point, index) => {
        const line = decorations.getRange(index)?.startLineNumber;
        return line && line !== point.line ? [{ from: point.line, to: line }] : [];
      });
      if (moves.length) void useBreakpoints.getState().moveLines(file, moves)
        .catch((error) => console.error("[craidd] Could not move saved breakpoints:", error));
    };
    window.addEventListener("craidd:file-saved", onSaved);
    return () => window.removeEventListener("craidd:file-saved", onSaved);
  }, []);

  if (!active) {
    return (
      <div className="flex-1 flex items-center justify-center text-zinc-600 text-sm bg-editor-bg">
        Open a file from File Discovery to view it.
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0 bg-editor-bg">
      <Editor
        height="100%"
        keepCurrentModel
        path={active.fileId}
        language={active.monacoLanguage}
        value={active.content}
        theme={theme === "craidd-dark" ? CRAIDD_DARK_THEME : theme}
        beforeMount={defineCraiddDarkTheme}
        onMount={(instance: editor.IStandaloneCodeEditor, monaco: Monaco) => {
          editorRef.current = instance;
          markCraiddEditor(instance, activeReadOnly);
          attachEditorSync(monaco as unknown as MonacoLike, editorRouting(monaco));
          attachMonaco(monaco);
          onReady?.(instance);
          const mainFile = () => useSolution.getState().activeFileId;
          setActiveEditor(instance, mainFile);
          instance.onDidFocusEditorText(() => { useSplit.getState().setSideFocused(false); setActiveEditor(instance, mainFile); });
          instance.onDidDispose(() => { if (getActiveEditor() === instance) setActiveEditor(null); });
          monacoRef.current = monaco;
          registerDebugHover(monaco);
          decorationsRef.current = instance.createDecorationsCollection();
          goldDecorationsRef.current = instance.createDecorationsCollection();
          refreshGold();
          refreshBreakpoints();
          revealCurrentNavigation(instance);
          instance.onDidChangeModel(() => { revealCurrentNavigation(instance); refreshBreakpoints(); refreshGold(); });
          const markersAtLine = (file: string, line: number) => {
            const decorations = decorationsRef.current;
            return {
              blue: trackedBluesRef.current.find((point, index) => point.file === file
                && decorations?.getRange(trackedPointsRef.current.length + index)?.startLineNumber === line),
              // Another session's invisible definition does not count as a marker here.
              red: trackedPointsRef.current.find((point, index) => point.file === file
                && decorations?.getRange(index)?.startLineNumber === line
                && activeAt(useBreakpoints.getState().points, file, point.line, viewedBreakpointTarget().instanceId) !== undefined),
            };
          };
          instance.onMouseDown((event) => {
            if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !event.event.leftButton) return;
            const file = useSolution.getState().activeFileId;
            const line = event.target.position?.lineNumber;
            if (line && (event.target as editor.IMouseTargetMargin).detail.glyphMarginLane === monaco.editor.GlyphMarginLane.Right) { setBreakpointMenu({x:event.event.posx,y:event.event.posy,line,markerKind:"gold"}); return; }
            if (!file || !line) return;
            setBreakpointError(null);
            const { blue, red } = markersAtLine(file, line);
            const site = callSitesRef.current.find((item) => item.line === line);
            if (blue && (red || blue.unreachable || blue.warning)) setBreakpointMenu({ x: event.event.posx, y: event.event.posy, line: blue.line, markerKind: "debug" });
            else if (blue) void removeLdiBlue(file, blue.line).catch((error) => setBreakpointError(String(error)));
            else if (!red && site?.partnerLabels.length === 1) {
              void setLdiBlue(file, line, site.partnerLabels[0]).catch((error) => setBreakpointError(String(error)));
            } else if (!red && site?.partnerLabels.length === 0 && site.configNames.length === 1) {
              void setupLdiBlue(file, line, site.configNames[0], true).catch((error) => setBreakpointError(String(error)));
            } else if (!red && site && (site.partnerLabels.length > 1 || site.configNames.length > 1)) {
              setBreakpointMenu({ x: event.event.posx, y: event.event.posy, line, markerKind: "debug" });
            } else void useBreakpoints.getState().toggle(file, red?.line ?? line, viewedBreakpointTarget()).catch((error) => setBreakpointError(String(error)));
          });
          instance.onContextMenu((event) => {
            if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN
              && event.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS) return;
            const line = event.target.position?.lineNumber;
            if (!line) return;
            event.event.preventDefault();
            const file = useSolution.getState().activeFileId;
            const markers = file ? markersAtLine(file, line) : null;
            const markerKind = event.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN
              ? (event.target as editor.IMouseTargetMargin).detail.glyphMarginLane === monaco.editor.GlyphMarginLane.Right ? "gold" : "debug"
              : file && useGold.getState().points.some(p => p.file === file && (p.start === line || p.end === line)) ? "gold" : "debug";
            setBreakpointMenu({ x: event.event.posx, y: event.event.posy, markerKind, line: markerKind === "gold" ? line : markers?.blue?.line ?? markers?.red?.line ?? line });
          });
        }}
        options={options}
      />
      {breakpointError && <div role="alert" className="absolute bottom-3 right-3 z-30 max-w-sm rounded border border-amber-600 bg-zinc-900 px-3 py-2 text-xs text-amber-200 shadow-xl">
        {breakpointError}
        <button type="button" className="ml-3 text-zinc-400 hover:text-white" onClick={() => setBreakpointError(null)}>Dismiss</button>
      </div>}
      {breakpointMenu && activeFileId && <BreakpointMenu file={activeFileId}
        markerKind={breakpointMenu.markerKind} line={breakpointMenu.line} x={breakpointMenu.x} y={breakpointMenu.y}
        callSite={callSites.find((site) => site.line === breakpointMenu.line)}
        onClose={() => setBreakpointMenu(null)} />}
    </div>
  );
}

export default memo(CodeView);
