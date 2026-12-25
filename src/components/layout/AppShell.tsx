import { PROFILER_TAB_ID, isFileTab } from "../../types/project";
import { showProfiler } from "../../lib/profilerWorkspace";
import { useEffect, useState } from "react";
import MenuBar from "../menu/MenuBar";
import AttachProcessDialog from "../dialogs/AttachProcessDialog";
import Toolbar from "./Toolbar";
import StatusBar from "./StatusBar";
import ActivityBar from "./ActivityBar";
import Sidebar from "../sidebar/Sidebar";
import EditorPane from "../editor/EditorPane";
import RightPanel from "../panels/RightPanel";
import BottomPanel from "../panels/BottomPanel";
import ResizeHandle from "./ResizeHandle";
import CommandPalette from "../command-palette/CommandPalette";
import AncestorSolutionDialog from "../dialogs/AncestorSolutionDialog";
import PreferencesDialog from "../preferences/PreferencesDialog";
import DeletedFileDialog from "../dialogs/DeletedFileDialog";
import SaveConflictDialog from "../dialogs/SaveConflictDialog";
import RenameSymbol from "../dialogs/RenameSymbol";
import CriticalWorkspaceBanner from "./CriticalWorkspaceBanner";
import EnvironmentNotice from "./EnvironmentNotice";
import NewProjectDialog from "../dialogs/NewProjectDialog";
import SaveSessionDialog from "../dialogs/SaveSessionDialog";
import SessionNotice from "./SessionNotice";
import { usePreferences } from "../../store/preferencesStore";
import { useLayout } from "../../store/layoutStore";
import { useKeyboardShortcuts } from "../../hooks/useKeyboardShortcuts";
import { watchOutsideEdits } from "../../lib/outsideEdits";
import { useSolution } from "../../store/solutionStore";
import { useBuild } from "../../store/buildStore";
import { listenToLinkedWindows, publishLinkedWindow, useLinkedWindows } from "../../store/linkedWindowsStore";
import { listenForBreakpointFocus } from "../../lib/breakpointFocus";
import { RemoteEditorPane } from "./RemoteContext";
import { listenForBreakpointChanges, useBreakpoints } from "../../store/breakpointStore";
import { listenToDebug, useDebug } from "../../store/debugStore";
import { listenToProfiling } from "../../store/profilingStore";
import { listenToGold, useGold } from "../../store/goldStore";
import { listenToLdi } from "../../store/ldiStore";

interface ProjectToolchainCheck {
  language: string;
  missing: string[];
  newlyFound: boolean;
  debuggerMissing: boolean;
}

const LANGUAGE_LABELS: Record<string, string> = {
  rust: "Rust", typescript: "TypeScript", javascript: "JavaScript",
  cpp: "C++", csharp: "C#", python: "Python",
};

export default function AppShell({ startProjectDialog = false, onCloseStartProjectDialog }: { startProjectDialog?: boolean; onCloseStartProjectDialog?: () => void }) {
  const [attachOpen, setAttachOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [prefsArea, setPrefsArea] = useState<"editor" | "toolchains">("editor");
  const [prefsLanguage, setPrefsLanguage] = useState("rust");
  const [toolchainChecks, setToolchainChecks] = useState<ProjectToolchainCheck[]>([]);
  const [toolchainError, setToolchainError] = useState<string | null>(null);
  const [successVisible, setSuccessVisible] = useState(false);
  const [issuesDismissed, setIssuesDismissed] = useState(false);
  const [debugDismissed, setDebugDismissed] = useState(false);
  const [debugDetailsOpen, setDebugDetailsOpen] = useState(false);
  const pendingSave = useSolution((s) => s.pendingSave);
  const setPendingSave = useSolution((s) => s.setPendingSave);
  const rootPath = useSolution((s) => s.rootPath);
  const clnPath = useSolution((s) => s.clnPath);
  const hasSolution = useSolution((s) => !!s.solution);
  const solution = useSolution((s) => s.solution);
  const selectedConfigName = useBuild((s) => s.selectedConfigName);
  const selectedProfileName = useBuild((s) => s.selectedProfileName);
  const mainChoices = useBuild((s) => s.mainChoices);
  const buildStatus = useBuild((s) => s.status);
  const debugStatus = useDebug((s) => s.status);
  const ownInstanceId = useLinkedWindows((s) => s.ownInstanceId);
  const buildProblems = useBuild((s) => s.problems);
  const remoteContext = useLinkedWindows((state) => state.windows.find((item) => item.windowLabel === state.viewedWindowLabel && item.windowLabel !== state.ownWindowLabel));
  const remoteEditing = useLinkedWindows((state) => state.remoteEditing);
  const setRemoteEditing = useLinkedWindows((state) => state.setRemoteEditing);
  const bannerState = useSolution((s) => s.bannerState);
  const isSolutionLoading = useSolution((s) => s.isSolutionLoading);
  const projectLanguages = [...new Set((solution?.projects ?? [])
    .filter((project) => !project.missing && project.language && project.language !== "config")
    .map((project) => project.language!))].sort().join(",");
  const savedConfig = [...(solution?.inferredConfigs ?? []), ...(solution?.configs ?? [])]
    .find((config) => config.name === selectedConfigName);
  const savedProject = solution?.projects.find((project) => project.path === savedConfig?.target);
  const selectionName = savedConfig?.bestFit ? savedConfig.name : savedProject?.name ?? savedConfig?.name ?? null;
  // In the solution's order, not that of the answers, or "Inspect tools" would open a different one each time.
  const checksInOrder = projectLanguages.split(",").flatMap((language) => toolchainChecks.filter((check) => check.language === language));
  const missingChecks = checksInOrder.filter((check) => check.missing.length > 0);
  const debugLanguages: Set<string> = new Set([...((solution?.configs) ?? []), ...((solution?.inferredConfigs) ?? [])]
    .filter((config) => config.kind === "debug")
    .map((config) => config.method === "cargo" ? "rust" : config.method === "dotnet" ? "csharp" : config.method === "cmake" ? "cpp" : ""));
  const missingDebuggers = checksInOrder.filter((check) => debugLanguages.has(check.language) && check.debuggerMissing);
  const debuggerMissing = missingDebuggers.length > 0;
  const openPreferences = (area: "editor" | "toolchains" = "editor", language = "rust") => {
    setPrefsArea(area);
    setPrefsLanguage(language);
    setPrefsOpen(true);
  };
  useEffect(() => {
    const subscriptions = [listenToProfiling(), listenToGold()];
    return () => { for (const subscription of subscriptions) void subscription.then(off => off()); };
  }, []);
  useEffect(() => { void useGold.getState().load(clnPath).catch(console.error); }, [clnPath]);
  useEffect(() => {
    const open = () => setAttachOpen(true);
    window.addEventListener("craidd:show-profiler", showProfiler);
    window.addEventListener("craidd:attach-process", open);
    return () => { window.removeEventListener("craidd:attach-process", open); window.removeEventListener("craidd:show-profiler", showProfiler); };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenToLinkedWindows().then((cleanup) => {
      if (disposed) cleanup(); else unlisten = cleanup;
    }).catch((error) => console.error("[craidd] Linked window listener failed:", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenToDebug().then((cleanup) => { if (disposed) cleanup(); else unlisten = cleanup; })
      .catch((error) => console.error("[craidd] Debug listener failed:", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenToLdi().then((cleanup) => { if (disposed) cleanup(); else unlisten = cleanup; })
      .catch((error) => console.error("[craidd] LDI listener failed:", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenForBreakpointChanges().then((cleanup) => {
      if (disposed) cleanup(); else unlisten = cleanup;
    }).catch((error) => console.error("[craidd] Breakpoint listener failed:", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    void useBreakpoints.getState().load(clnPath)
      .catch((error) => console.error("[craidd] Could not load breakpoints:", error));
  }, [clnPath]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenForBreakpointFocus().then((cleanup) => {
      if (disposed) cleanup(); else unlisten = cleanup;
    }).catch((error) => console.error("[craidd] Breakpoint focus listener failed:", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    void publishLinkedWindow(solution, clnPath)
      .catch((error) => console.error("[craidd] Could not update linked window:", error));
  }, [solution, clnPath, selectedConfigName, mainChoices, buildStatus, debugStatus]);

  useEffect(() => {
    if (!clnPath) return;
    const timer = window.setTimeout(() => {
      void publishLinkedWindow(solution, clnPath)
        .catch((error) => console.error("[craidd] Could not share build problems:", error));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [buildProblems]);
  useEffect(() => {
    let timer: number | undefined;
    const publish = (delay = 180) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const state = useSolution.getState();
        void publishLinkedWindow(state.solution, state.clnPath)
          .catch((error) => console.error("[craidd] Could not share window context:", error));
      }, delay);
    };
    const unlistenSolution = useSolution.subscribe((state, previous) => {
      if (state.activeFileId !== previous.activeFileId || state.tabs !== previous.tabs) {
        const oldTab = previous.tabs.filter(isFileTab).find((item) => item.fileId === previous.activeFileId);
        const newTab = state.tabs.filter(isFileTab).find((item) => item.fileId === state.activeFileId);
        const typing = state.activeFileId === previous.activeFileId && oldTab?.content !== newTab?.content;
        publish(typing ? 600 : 80);
      }
    });
    const unlistenBuild = useBuild.subscribe((state, previous) => {
      if (state.selectedProfileName !== previous.selectedProfileName || state.output !== previous.output) publish();
    });
    const unlistenDebug = useDebug.subscribe((state, previous) => {
      if (state.output !== previous.output || state.status !== previous.status ||
        state.file !== previous.file || state.line !== previous.line ||
        state.frames !== previous.frames || state.variables !== previous.variables) publish();
    });
    return () => { window.clearTimeout(timer); unlistenSolution(); unlistenBuild(); unlistenDebug(); };
  }, []);
  useKeyboardShortcuts(
    () => setPaletteOpen(true),
    () => openPreferences(),
  );

  useEffect(() => {
    let cancelled = false;
    setToolchainChecks([]);
    setToolchainError(null);
    setSuccessVisible(false);
    setIssuesDismissed(false);
    setDebugDismissed(false);
    setDebugDetailsOpen(false);
    if (isSolutionLoading || !solution || !projectLanguages) return;
    const languages = projectLanguages.split(",");
    const asked = new Map<string, number>();
    const known = new Map<string, ProjectToolchainCheck>();
    const look = async (language: string) => {
      const turn = (asked.get(language) ?? 0) + 1;
      asked.set(language, turn);
      const outdated = () => cancelled || asked.get(language) !== turn;
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const check = await invoke<ProjectToolchainCheck>("ensure_project_toolchain", { language, root: rootPath });
        if (outdated()) return;
        const before = known.get(language);
        known.set(language, check);
        setToolchainChecks((previous) => [...previous.filter((item) => item.language !== language), check]);
        if (check.newlyFound) setSuccessVisible(true);
        // A notice that the user closed stays closed until something else goes missing.
        if (check.missing.some((tool) => !before?.missing.includes(tool))) setIssuesDismissed(false);
        if (check.debuggerMissing && !before?.debuggerMissing) setDebugDismissed(false);
        if (!before) window.dispatchEvent(new CustomEvent("craidd:toolchains-checked", { detail: [language] }));
      } catch (error) {
        if (!outdated()) setToolchainError(`${LANGUAGE_LABELS[language] ?? language}: ${String(error)}`);
      }
    };
    for (const language of languages) void look(language);
    // A tool was chosen or looked for again, in this window or another.
    const listening = import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string>("craidd:toolchain-changed", ({ payload }) => { if (languages.includes(payload)) void look(payload); }));
    return () => { cancelled = true; void listening.then((stop) => stop()); };
  }, [rootPath, projectLanguages, isSolutionLoading]);

  useEffect(() => {
    if (!successVisible) return;
    const timer = window.setTimeout(() => setSuccessVisible(false), 7000);
    return () => window.clearTimeout(timer);
  }, [successVisible, toolchainChecks]);

  useEffect(() => {
    if (isSolutionLoading || !rootPath) return;
    const kind = hasSolution && clnPath ? "solution" :
      !hasSolution && (bannerState === "no-solution" || bannerState === "inside-parent") ? "folder" : null;
    if (!kind) return;
    const path = kind === "solution" ? clnPath! : rootPath;
    const timer = window.setTimeout(() => {
      void import("@tauri-apps/api/core").then(({ invoke }) =>
        invoke("record_workspace_open", {
          path, kind, selectedConfigName, selectedProfileName, selectionName, instanceId: ownInstanceId,
        })
      ).catch((error) => console.error("[craidd] Could not record recent workspace:", error));
    }, 80);
    return () => window.clearTimeout(timer);
  }, [rootPath, clnPath, hasSolution, bannerState, isSolutionLoading, selectedConfigName, selectedProfileName, selectionName, ownInstanceId]);

  // Refresh disk state for all open tabs whenever the window regains focus.
  useEffect(() => {
    const onFocus = () => {
      void useSolution.getState().refreshDiskStates();
      void useSolution.getState().refreshProjectMarkers();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  // An edit by another program shows while the window keeps focus, too.
  useEffect(() => watchOutsideEdits(
    () => useSolution.getState().refreshDiskStates({ settled: true }),
    () => document.visibilityState === "visible",
  ), []);

  const sidebarVisible = usePreferences((s) => s.sidebarVisible);
  const bottomPanelVisible = usePreferences((s) => s.bottomPanelVisible);
  const rightPanelVisible = usePreferences((s) => s.rightPanelVisible);
  const profilerActive = useSolution((s) => s.activeTabId === PROFILER_TAB_ID);

  const sidebarWidth = useLayout((s) => s.sidebarWidth);
  const setSidebarWidth = useLayout((s) => s.setSidebarWidth);
  const rightPanelWidth = useLayout((s) => s.rightPanelWidth);
  const setRightPanelWidth = useLayout((s) => s.setRightPanelWidth);
  const profilerFocus = useLayout(s=>s.profilerFocus) && profilerActive;
  const bottomPanelHeight = useLayout((s) => s.bottomPanelHeight);
  const setBottomPanelHeight = useLayout((s) => s.setBottomPanelHeight);

  return (
    <div className="h-screen w-screen flex flex-col bg-zinc-950 text-zinc-300 text-[13px] overflow-hidden">
      {attachOpen && <AttachProcessDialog onClose={() => setAttachOpen(false)} />}
      <MenuBar openCommandPalette={() => setPaletteOpen(true)} openPreferences={() => openPreferences()} />
      <Toolbar />
      {successVisible && (
        <EnvironmentNotice tone="info" title="Toolchain found" action="Inspect here"
          onAction={() => { setSuccessVisible(false); openPreferences("toolchains", toolchainChecks.find((check) => check.newlyFound)?.language ?? "rust"); }}
          onDismiss={() => setSuccessVisible(false)}>
          Found a toolchain for your project(s). This notice closes automatically.
        </EnvironmentNotice>
      )}
      {!issuesDismissed && (missingChecks.length > 0 || toolchainError) && (
        <EnvironmentNotice tone="danger" title="Tools missing" action="Inspect tools"
          onAction={() => { setIssuesDismissed(true); openPreferences("toolchains", missingChecks[0]?.language ?? "rust"); }}
          onDismiss={() => setIssuesDismissed(true)}>
          {missingChecks.map((check) => `${LANGUAGE_LABELS[check.language] ?? check.language}: ${check.missing.join(", ")}`).join(" · ")}
          {toolchainError && <span className="block">Detection failed: {toolchainError}</span>}
        </EnvironmentNotice>
      )}
      {!debugDismissed && debuggerMissing && (
        <EnvironmentNotice tone="warning" title="Debugger not detected" action="Learn more"
          onAction={() => setDebugDetailsOpen((open) => !open)} onDismiss={() => setDebugDismissed(true)}>
          {missingDebuggers.map((check) => `${LANGUAGE_LABELS[check.language] ?? check.language}: ${check.language === "csharp" ? "netcoredbg" : "lldb-dap"}`).join(" · ")} is missing.
          {debugDetailsOpen && <span className="block mt-1">Install the debugger, then rescan, or choose its path in File → Preferences → Toolchain. Craidd uses it for breakpoints, stepping, stack frames, and variables.</span>}
        </EnvironmentNotice>
      )}

      <div className="flex-1 flex min-h-0">
        <ActivityBar />
        {sidebarVisible && !profilerFocus && (
          <>
            <div style={{ width: sidebarWidth }} className="h-full shrink-0"><Sidebar /></div>
            <ResizeHandle orientation="vertical" onDrag={(delta) => setSidebarWidth(sidebarWidth + delta)} />
          </>
        )}

        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="relative flex-1 min-h-0 flex flex-col">
            {remoteContext && remoteEditing && <div className="h-8 shrink-0 flex items-center gap-2 px-3 border-b border-blue-900/50 bg-blue-950/30 text-[11px] text-zinc-300">
              <span className="truncate">Editing in this window · controlling {remoteContext.selectedConfigName ?? remoteContext.projectName} (CS{remoteContext.windowId})</span>
              <button type="button" className="ml-auto shrink-0 text-blue-300 hover:text-blue-100" onClick={() => setRemoteEditing(false)}>View hidden preview</button>
            </div>}
            <div className={"flex-1 min-h-0 flex flex-col " + (remoteContext && !remoteEditing ? "invisible pointer-events-none" : "")}
              aria-hidden={Boolean(remoteContext && !remoteEditing)}>
              <EditorPane />
            </div>
            {remoteContext && !remoteEditing && <div className="absolute inset-0 flex flex-col min-h-0"><RemoteEditorPane context={remoteContext} /></div>}
          </div>
          <div hidden={!bottomPanelVisible || profilerFocus} className="shrink-0">
            <ResizeHandle orientation="horizontal" onDrag={(delta) => setBottomPanelHeight(bottomPanelHeight - delta)} />
            <div style={{ height: bottomPanelHeight }} className="shrink-0 bottom-panel-frame"><BottomPanel /></div>
          </div>
        </div>

        {rightPanelVisible && !profilerActive && (
          <>
            <ResizeHandle orientation="vertical" onDrag={(delta) => setRightPanelWidth(rightPanelWidth - delta)} />
            <div style={{ width: rightPanelWidth }} className="h-full shrink-0"><RightPanel /></div>
          </>
        )}
      </div>

      <StatusBar />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <AncestorSolutionDialog />
      <SaveSessionDialog />
      <SessionNotice />
      <RenameSymbol />
      {prefsOpen && <PreferencesDialog initialArea={prefsArea} initialLanguage={prefsLanguage} onClose={() => setPrefsOpen(false)} />}
      {pendingSave?.kind === "deleted" && (
        <DeletedFileDialog
          fileId={pendingSave.fileId}
          onClose={() => setPendingSave(null)}
        />
      )}
      {pendingSave?.kind === "newer" && (
        <SaveConflictDialog
          fileId={pendingSave.fileId}
          onClose={() => setPendingSave(null)}
        />
      )}
      <CriticalWorkspaceBanner />
      {startProjectDialog && <NewProjectDialog onClose={(options) => {
        onCloseStartProjectDialog?.();
        if (options?.fineTuneAfter && options.projectName) {
          const project = useSolution.getState().solution?.projects.find((item) => item.name === options.projectName);
          if (project) window.dispatchEvent(new CustomEvent("craidd:fine-tune-project", { detail: project.id }));
        }
      }} />}
    </div>
  );
}
