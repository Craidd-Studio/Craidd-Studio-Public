import TerminalPanel from "./TerminalPanel";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useBuild } from "../../store/buildStore";
import { useDebug } from "../../store/debugStore";
import { useSolution } from "../../store/solutionStore";
import { useLinkedWindows, revealLinkedProblem } from "../../store/linkedWindowsStore";
import { appendOutput, cleanOutput, currentLog, currentOutput, isAtOutputBottom } from "../../lib/outputPresentation";
import { formatBuildOutput } from "../../lib/buildDiagnostics";
import { provisionalNotices, provisionalSource, useLsp } from "../../store/lspStore";
import { restartSession } from "../../lib/lsp/bridge";

/** ◇ Rows rendered at once; stored and counted totals stay exact. */
const PROBLEM_ROWS = 500;

type Row = { key: string; file: string; line: number; column: number; severity: string; message: string; code?: string;
  windowLabel: string; projectName: string | null; origin: "build" | "push" | "pull"; source?: string; external?: boolean;
  /** From a session whose diagnostics are guesses (IDE run N1). */
  provisional?: boolean };

const tabs = [
  { id: "output", label: "Output" },
  { id: "problems", label: "Problems" },
  { id: "terminal", label: "Terminal" },
] as const;

type Tab = typeof tabs[number]["id"];

export default function BottomPanel() {
  const [tab, setTab] = useState<Tab>("output");
  useEffect(() => {
    const show = () => setTab("terminal");
    window.addEventListener("craidd:new-terminal", show);
    return () => window.removeEventListener("craidd:new-terminal", show);
  }, []);
  // The Output tab shows one source at a time: build/debug output, or the language servers' logs.
  const [outputView, setOutputView] = useState<"main" | "lsp">("main");
  const lspEnabled = useLsp((state) => state.enabled);
  const lspOutput = useLsp((state) => state.output);
  const droppedLogs = useLsp((state) => state.droppedLogs);
  const lspProblems = useLsp((state) => state.problems);
  const evictedFiles = useLsp((state) => state.evictedFiles);
  const notRetained = useLsp((state) => state.notRetained);
  const pullUnknown = useLsp((state) => state.pullUnknown);
  const lspSessions = useLsp((state) => state.sessions);
  const notices = provisionalNotices(lspSessions);
  useEffect(() => {
    const show = (event: Event) => { setTab("output"); setOutputView((event as CustomEvent<string>).detail === "lsp" ? "lsp" : "main"); };
    window.addEventListener("craidd:show-output", show);
    return () => window.removeEventListener("craidd:show-output", show);
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const [errorAttention, setErrorAttention] = useState(false);
  const seenErrors = useRef(new Set<string>());
  const output = useBuild((state) => state.output);
  const debugOutput = useDebug((state) => state.output);
  const debugStatus = useDebug((state) => state.status);
  const outputTurn = useBuild((state) => state.outputTurn);
  const debugOutputTurn = useDebug((state) => state.outputTurn);
  const artifact = useBuild((state) => state.artifact);
  const problems = useBuild((state) => state.problems);
  const linked = useLinkedWindows();
  const remote = linked.windows.find((item) => item.windowLabel === linked.viewedWindowLabel
    && item.windowLabel !== linked.ownWindowLabel);
  const shownProblems = linked.linked ? linked.problems.filter((problem) => !remote || problem.windowLabel === remote.windowLabel)
    : problems.map((problem) => ({ ...problem, windowLabel: "", projectName: "" }));
  const revealFile = useSolution((state) => state.revealFile);
  // Build problems and live language-server diagnostics stay separate sources, merged only here.
  const liveRows: Row[] = remote ? [] : lspProblems.map((p) => ({ key: p.key, file: p.file, line: p.line, column: p.column,
    severity: p.severity, message: p.message, code: p.code, windowLabel: "", projectName: p.projectName, origin: p.route,
    source: lspSessions[p.session]?.provisional ? provisionalSource(p.source) : p.source, external: p.external,
    provisional: Boolean(lspSessions[p.session]?.provisional) }));
  const rows: Row[] = [...shownProblems.map((p, index) => ({ ...p, key: `b:${p.windowLabel}:${p.file}:${p.line}:${p.column}:${index}`,
    origin: "build" as const })), ...liveRows];
  const count = (list: { severity: string }[], severity: string) => list.filter((p) => p.severity === severity).length;
  const errors = count(rows, "error");
  const errorKeys = JSON.stringify(shownProblems.filter((problem) => problem.severity === "error")
    .map((problem) => `${problem.windowLabel}:${problem.file}:${problem.line}:${problem.column}:${problem.message}`));
  const shownOutput = remote ? formatBuildOutput(remote.output || "No output yet.")
    : cleanOutput(currentOutput({ status: debugStatus, output: debugOutput, outputTurn: debugOutputTurn },
      { output, outputTurn }) || "No output yet.");
  const outputSource = remote?.windowLabel ?? "own";
  const activeId = useBuild((state) => state.activeId);
  const changeFollow = (enabled: boolean) => { followRef.current = enabled; setFollowing(enabled); };

  useEffect(() => {
    if (remote && errors > 0) setTab("problems");
  }, [remote?.windowLabel, errors]);

  useEffect(() => {
    const current = new Set<string>(JSON.parse(errorKeys));
    const added = [...current].some((key) => !seenErrors.current.has(key));
    seenErrors.current = current;
    if (current.size === 0 || tab === "problems") setErrorAttention(false);
    else if (added) setErrorAttention(true);
  }, [errorKeys, tab]);
  useEffect(() => {
    if (!errorAttention) return;
    const timer = window.setTimeout(() => setErrorAttention(false), 4000);
    return () => window.clearTimeout(timer);
  }, [errorAttention]);

  // New sessions and switching windows start at the latest output. Subsequent
  // updates follow only while enabled; scrolling up lets the user read history.
  useLayoutEffect(() => {
    followRef.current = true;
    setFollowing(true);
  }, [outputSource]);
  useLayoutEffect(() => {
    if (activeId !== null || debugStatus === "building") {
      followRef.current = true;
      setFollowing(true);
    }
  }, [activeId, debugStatus]);
  useLayoutEffect(() => {
    if (tab === "output" && followRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [shownOutput, artifact, tab, following, outputSource, activeId]);
  return (
    <div className="bg-zinc-900 border-t border-zinc-800 flex flex-col shrink-0 h-full">
      <div className="h-8 flex items-center px-3 gap-4 border-b border-zinc-800 text-xs shrink-0">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => { setTab(t.id); if (t.id === "problems") setErrorAttention(false); }}
            className={
              "pb-1.5 -mb-1.5 border-b-2 transition-colors " +
              (tab === t.id
                ? "text-zinc-200 font-medium border-blue-500"
                : t.id === "problems" && errors > 0 ? "text-red-400 hover:text-red-300 border-transparent" : "text-zinc-500 hover:text-zinc-300 border-transparent") +
              (t.id === "problems" && errorAttention ? " motion-safe:animate-pulse" : "")
            }
          >
            {t.label}{t.id === "output" && remote ? ` · ${remote.projectName}` : ""}{t.id === "problems" && shownProblems.length > 0 ? ` (${errors || shownProblems.length})` : ""}
          </button>
        ))}
        {tab === "output" && (lspEnabled || lspOutput.length > 0) && <span className="ml-auto flex items-center gap-1 text-[11px]">
          {(["main", "lsp"] as const).map((source) => <button key={source} type="button" aria-pressed={outputView === source}
            onClick={() => setOutputView(source)}
            className={outputView === source ? "text-zinc-200" : "text-zinc-500 hover:text-zinc-300"}>
            {source === "main" ? "Build / Debug" : "Language Server"}</button>)}
        </span>}
        {tab === "output" && <button type="button" aria-pressed={following}
          title={following ? "Following new output. Scroll up to pause." : "Resume following the latest output"}
          onClick={() => changeFollow(!following)}
          className={((lspEnabled || lspOutput.length > 0) ? "" : "ml-auto ") + "text-[11px] whitespace-nowrap " + (following ? "text-blue-400" : "text-zinc-400 hover:text-zinc-200")}>
          {following ? "↓ Following" : "↓ Follow output"}
        </button>}
        <span role="status" className="sr-only">{errorAttention ? `${errors} build errors. Open Problems for details.` : ""}</span>
      </div>
      <TerminalPanel visible={tab === "terminal"} />
      <div hidden={tab === "terminal"} ref={scrollRef} onScroll={(event) => {
        if (tab !== "output") return;
        const node = event.currentTarget;
        changeFollow(isAtOutputBottom(node.scrollTop, node.scrollHeight, node.clientHeight));
      }} className="flex-1 min-h-0 overflow-y-auto scroll-thin p-3 mono text-[11.5px] leading-5 text-zinc-400">
        {tab === "output" && outputView === "lsp" && (
          <pre className="whitespace-pre-wrap break-words">
            {droppedLogs > 0 && <span className="text-amber-400">{droppedLogs} older language-server lines dropped (bounded log).{"\n"}</span>}
            {lspOutput.length === 0 ? "No language-server output yet." : lspOutput.map((line) => line.text).join("\n")}
          </pre>
        )}
        {tab === "output" && outputView === "main" && (
          <pre className="whitespace-pre-wrap break-words">
            {renderOutput(shownOutput)}
            {!remote && artifact && debugStatus === "idle" && !output.includes(artifact) ? `\nArtifact: ${artifact}` : ""}
          </pre>
        )}
        {tab === "problems" && !remote && notices.map(({ generation, name, provisional }) => (
          <div key={`provisional:${generation}`} role="status" className="mb-1 rounded border border-amber-700/60 bg-amber-950/40 px-2 py-1.5 text-amber-200">
            <div className="font-medium">⚠ {name}: diagnostics are provisional — missing {provisional.missing}</div>
            <div className="text-[11px] text-amber-200/80">{provisional.consequence}.</div>
            <div className="text-[11px] text-amber-100">To fix: {provisional.fix}.</div>
            <button type="button" onClick={() => void restartSession(generation).catch((error) => console.warn("[lsp] restart failed:", error))}
              className="mt-1 rounded bg-amber-900/60 px-2 py-0.5 text-[11px] text-amber-100 hover:bg-amber-800">↻ Restart {name}</button>
          </div>
        ))}
        {tab === "problems" && (rows.length === 0 ? (
          <div className="text-zinc-500">{pullUnknown > 0 ? `No build problems. Language-server results are not available yet for ${pullUnknown} open file${pullUnknown === 1 ? "" : "s"} (the workspace is still loading or has not been checked).`
            : lspEnabled ? "No problems from the last build or the language server." : "No build problems for this run."}</div>
        ) : (
          <div className="space-y-0.5">
            {linked.linked && <div className="text-[10px] uppercase tracking-wider text-amber-500/80 px-2 pb-1">Linked solution · {linked.members.length} windows</div>}
            <div className="text-[10px] text-zinc-500 px-2 pb-1">
              Build (last build): {count(shownProblems, "error")} errors, {count(shownProblems, "warning")} warnings
              {!remote && <> · Language server (live): {count(liveRows, "error")} errors, {count(liveRows, "warning")} warnings</>}
              {!remote && liveRows.some((row) => row.provisional) && <span className="text-amber-400"> ({liveRows.filter((row) => row.provisional).length} provisional)</span>}
              {" · "}the same error can appear once per source
              {pullUnknown > 0 && <span className="text-zinc-400"> · results pending for {pullUnknown} open file{pullUnknown === 1 ? "" : "s"}</span>}
              {(evictedFiles > 0 || notRetained > 0) && <span className="text-amber-400"> · counts are at least: diagnostics for {evictedFiles} files
                {notRetained > 0 ? ` and ${notRetained} more diagnostics` : ""} not retained</span>}
              {rows.length > PROBLEM_ROWS && <span> · showing {PROBLEM_ROWS} of {rows.length}</span>}
            </div>
            {rows.slice(0, PROBLEM_ROWS).map((problem) => (
              <button
                key={problem.key}
                type="button"
                onClick={() => void (async () => {
                  if (!linked.linked || problem.origin !== "build") { await revealFile(problem.file, problem.line, problem.column); return; }
                  await revealLinkedProblem(problem.windowLabel, { ...problem, severity: problem.severity === "error" ? "error" : "warning" });
                  if (remote?.windowLabel === problem.windowLabel && !remote.visible) {
                    await revealFile(problem.file, problem.line, problem.column);
                    if (useSolution.getState().tabs.some((item) => item.kind === "file" && item.fileId === problem.file)) {
                      useLinkedWindows.getState().setRemoteEditing(true);
                    }
                  }
                })().catch((error) => console.error("[craidd] Could not reveal problem:", error))}
                className="w-full flex items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-800 focus-visible:outline focus-visible:outline-blue-500"
                title={`${problem.file}:${problem.line}:${problem.column}`}
              >
                <span className={problem.severity === "error" ? "text-red-400" : problem.severity === "warning" ? "text-amber-400" : "text-blue-400"}>●</span>
                <span title={problem.origin === "build" ? "From the last build"
                  : problem.provisional ? "Provisional: the language server is guessing the compiler flags (see the notice above)"
                  : `Live language-server result (${problem.origin === "pull" ? "pulled" : "pushed"})`}
                  className={"shrink-0 rounded px-1 text-[9px] uppercase tracking-wide " + (problem.origin === "build" ? "bg-zinc-800 text-zinc-400"
                    : problem.provisional ? "bg-amber-950 text-amber-300" : "bg-blue-950 text-blue-300")}>
                  {problem.origin === "build" ? "Build" : `Live · ${problem.source}`}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-zinc-200 break-words">{problem.message}</span>
                  <span className="block text-[10px] text-zinc-500 truncate">
                    {linked.linked && problem.origin === "build" && <span className="text-amber-500/80">{problem.projectName} · </span>}
                    {problem.origin !== "build" && <span className="text-zinc-400">{problem.external ? "external" : problem.projectName} · </span>}
                    {problem.file.split("/").pop()}:{problem.line}:{problem.column}
                    {problem.code ? ` · ${problem.code}` : ""}
                  </span>
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function browserUrl(text: string): string | null {
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // Kestrel can print a wildcard bind address; browsers need a real host.
    if (url.hostname === "0.0.0.0" || url.hostname === "[::]") {
      url.hostname = "localhost";
    }
    return url.toString();
  } catch {
    return null;
  }
}

function renderOutput(output: string) {
  return output.split(/(https?:\/\/[^\s<>"']+)/g).map((part, index) => {
    if (!/^https?:\/\//.test(part)) return part;
    const trailing = part.match(/[),.;]+$/)?.[0] ?? "";
    const visible = trailing ? part.slice(0, -trailing.length) : part;
    const target = browserUrl(visible);
    if (!target) return part;
    return (
      <span key={index}>
        <button
          type="button"
          title={`Open ${target} in browser`}
          className="text-blue-400 hover:text-blue-300 underline underline-offset-2"
          onClick={() => void openUrl(target).catch((error) => {
            // Add to the log being shown, so a failed link does not replace it.
            const message = `Could not open browser: ${String(error)}`;
            if (currentLog(useDebug.getState(), useBuild.getState()) === "debug") {
              useDebug.setState((state) => ({ output: appendOutput(state.output, message) }));
            } else useBuild.setState((state) => ({ output: appendOutput(state.output, message) }));
          })}
        >{visible}</button>{trailing}
      </span>
    );
  });
}
