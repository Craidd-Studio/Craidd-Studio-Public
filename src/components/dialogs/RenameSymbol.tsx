import { useEffect, useRef, useState } from "react";
import { applyRename, nameProblem, planRename, revertRename, type RenamePlan, type RenameTarget } from "../../lib/lsp/rename";
import { useRename } from "../../store/renameStore";
import { getActiveEditor } from "../../lib/activeEditor";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const text = (error: unknown) => (error instanceof Error ? error.message : String(error));
const plain = "px-3 py-1 rounded text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40";
const primary = "px-3 py-1 rounded text-xs bg-blue-700 hover:bg-blue-600 text-white disabled:opacity-40";

export default function RenameSymbol() {
  const dialog = useRename((s) => s.dialog);
  const applied = useRename((s) => s.applied);
  return <>
    {dialog && ("waiting" in dialog ? <Waiting /> : "reason" in dialog ? <Reason reason={dialog.reason} /> : <Rename key={JSON.stringify(dialog.target)} target={dialog.target} />)}
    {applied && !dialog && <Done />}
  </>;
}

function close() { useRename.getState().close(); getActiveEditor()?.focus(); }

function Frame({ title, onEscape, children }: { title: string; onEscape: () => void; children: React.ReactNode }) {
  return <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50"
    onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") onEscape(); }}>
    <div role="dialog" aria-label={title} className="w-[560px] max-w-[95vw] bg-zinc-900 border border-zinc-700 rounded-lg shadow-2xl overflow-hidden text-xs text-zinc-300">
      <div className="px-4 py-3 border-b border-zinc-800 text-sm text-zinc-200 font-medium">{title}</div>
      {children}
    </div>
  </div>;
}

function Reason({ reason }: { reason: string }) {
  return <Frame title="Rename is not available" onEscape={close}>
    <p className="px-4 py-4 leading-5">{reason}</p>
    <div className="px-4 py-3 border-t border-zinc-800 flex justify-end"><button autoFocus className={primary} onClick={close}>Close</button></div>
  </Frame>;
}

/** The dialog itself has the focus, not Cancel: a name typed at once must not press it. */
function Waiting() {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { body.current?.focus(); }, []);
  return <Frame title="Rename" onEscape={close}>
    <div ref={body} tabIndex={-1} className="px-4 py-4 leading-5 outline-none"><p role="status">Waiting for the language server to read this file…</p></div>
    <div className="px-4 py-3 border-t border-zinc-800 flex justify-end"><button className={plain} onClick={close}>Cancel</button></div>
  </Frame>;
}

function Rename({ target }: { target: RenameTarget }) {
  const [name, setName] = useState(target.old);
  const [plan, setPlan] = useState<RenamePlan | null>(null);
  const [busy, setBusy] = useState<"looking" | "renaming" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => () => { run.current = -1; }, []);
  useEffect(() => { if (plan) confirm.current?.focus(); }, [plan]);
  const problem = nameProblem(target.old, name);
  const host = useRename.getState().host!;

  const preview = async () => {
    if (problem || busy) { if (name !== target.old) setError(problem); return; }
    const mine = ++run.current;
    setBusy("looking"); setError(null);
    try { const found = await planRename(host, target, name); if (run.current === mine) setPlan(found); }
    catch (cause) { if (run.current === mine) setError(text(cause)); }
    if (run.current === mine) setBusy(null);
  };
  const apply = async () => {
    if (!plan || busy) return;
    setBusy("renaming"); setError(null);
    try {
      const result = await applyRename(host, target, name, plan);
      if ("applied" in result) { useRename.setState({ applied: result.applied }); close(); return; }
      setPlan(result.changed);
      setError("The project changed while you were looking. Nothing was renamed. This is the new list.");
    } catch (cause) { setPlan(null); setError(text(cause)); }
    setBusy(null);
  };
  // Until files are being changed, leaving is free: nothing has been touched.
  const cancel = () => { if (busy !== "renaming") close(); };
  const edits = plan?.files.reduce((n, file) => n + file.count, 0) ?? 0;
  const open = plan?.files.filter((file) => file.tab !== null).length ?? 0;

  return <Frame title={`Rename ${target.old}`} onEscape={cancel}>
    <div className="px-4 py-4 leading-5">
      <input autoFocus aria-label="New name" value={name} spellCheck={false} disabled={busy !== null}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => { setName(event.target.value); setPlan(null); setError(null); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void preview(); } }}
        className="w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100 outline-none focus:border-blue-600" />
      {(error || (problem && name !== target.old)) && <p role="alert" className="mt-2 text-amber-300 break-words">{error ?? problem}</p>}
      {busy === "looking" && <p role="status" className="mt-2 text-zinc-500">Finding every use…</p>}
      {plan && <>
        <p className="mt-3 text-zinc-200">{plural(edits, "edit")} in {plural(plan.files.length, "file")}. Nothing has been changed yet.</p>
        <ul aria-label="Files to change" className="mt-2 max-h-[38vh] overflow-auto border border-zinc-800 rounded font-mono">
          {plan.files.map((file) => <li key={file.path} className="flex gap-2 px-2 py-0.5 border-b border-zinc-800/60 last:border-0">
            <span className="flex-1 truncate" title={file.path}>{file.name}</span>
            <span className="text-zinc-500">{file.tab !== null ? "open" : ""}</span>
            <span className="w-8 text-right text-zinc-400">{file.count}</span>
          </li>)}
        </ul>
        {plan.notes.map((note) => <p key={note} className="mt-2 text-amber-300">{note}</p>)}
        <p className="mt-2 text-zinc-500">
          {open > 0 && `${plural(open, "open file")} will be edited but not saved. `}
          {plan.files.length > open && `${plural(plan.files.length - open, "other file")} will be written to disk. `}
          Files outside every loaded TypeScript project are not searched.
        </p>
      </>}
    </div>
    <div className="px-4 py-3 border-t border-zinc-800 flex justify-end gap-2">
      <button className={plain} disabled={busy === "renaming"} onClick={cancel}>Cancel</button>
      {plan ? <button ref={confirm} className={primary} disabled={busy !== null} onClick={() => void apply()}>{busy === "renaming" ? "Renaming…" : "Rename"}</button>
        : <button className={primary} disabled={busy !== null || problem !== null} onClick={() => void preview()}>Show changes</button>}
    </div>
  </Frame>;
}

/** What the rename did. It stays until dismissed: files that were not open have no Undo but this. */
function Done() {
  const applied = useRename((s) => s.applied)!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setBusy(false); setError(null); }, [applied]);
  const revert = async () => {
    setBusy(true); setError(null);
    try { await revertRename(useRename.getState().host!, applied); useRename.setState({ applied: null }); }
    catch (cause) { setError(text(cause)); setBusy(false); }
  };
  return <div role="status" aria-label="Rename result" className="fixed bottom-10 right-4 z-[115] max-w-md rounded border border-zinc-700 bg-zinc-900 px-4 py-3 text-xs leading-5 text-zinc-200 shadow-xl">
    <p>Renamed {applied.old} to {applied.name}: {plural(applied.edits, "edit")} in {plural(applied.written + applied.open.length, "file")}.</p>
    {applied.open.length > 0 && <p className="text-zinc-400">{plural(applied.open.length, "open file")} not saved yet. Undo works in each one separately. Revert puts {applied.open.length === 1 ? "it" : "them"} back in the editor and does not save: save again any you have saved since.</p>}
    {applied.written > 0 && <p className="text-zinc-400">{plural(applied.written, "file")} written to disk. Undo does not cover {applied.written === 1 ? "it" : "them"}; Revert does.</p>}
    {error && <p role="alert" className="mt-1 text-amber-300 break-words">{error}</p>}
    <div className="mt-2 flex justify-end gap-3">
      <button type="button" disabled={busy} className="text-blue-300 disabled:text-zinc-500" onClick={() => void revert()}>{busy ? "Reverting…" : "Revert rename"}</button>
      <button type="button" disabled={busy} className="text-zinc-400 disabled:opacity-40" onClick={() => useRename.setState({ applied: null })}>Dismiss</button>
    </div>
  </div>;
}
