import { useEffect, useRef, useState } from "react";
import { prepareOwnWindow } from "../../store/linkedWindowsStore";
import { useSolution } from "../../store/solutionStore";
import { isDeletedTab, isFileTab, isUnsaved } from "../../types/project";

const unsaved = () => useSolution.getState().tabs.filter(isFileTab).filter(isUnsaved)
  .map((tab) => ({ path: tab.fileId, name: tab.name, deleted: isDeletedTab(tab) }));

const answer = async (close: boolean) => {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("answer_window_close", { close });
};

/** Asks about unsaved files when the desktop closes this window: its X, Alt+F4 or the taskbar. */
export default function CloseGuard() {
  const [files, setFiles] = useState<ReturnType<typeof unsaved> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const { invoke } = await import("@tauri-apps/api/core");
      const stop = await getCurrentWebviewWindow().listen("craidd:close-requested", () => {
        const dirty = unsaved();
        if (dirty.length > 0) { setError(null); setFiles(dirty); }
        void answer(dirty.length === 0).catch((cause) => console.error("[craidd] Could not answer the close request:", cause));
      });
      if (disposed) { stop(); return; }
      unlisten = stop;
      await invoke("guard_window_close");
      if (disposed) return;
      // The desktop's log-out dialog is told while a file is not saved.
      let told = false;
      const tell = () => {
        const now = unsaved().length > 0;
        if (now === told) return;
        told = now;
        void invoke("set_window_unsaved", { unsaved: now }).catch((cause) => console.error("[craidd] Logging out will not mention unsaved files:", cause));
      };
      unsubscribe = useSolution.subscribe((state, previous) => { if (state.tabs !== previous.tabs) tell(); });
      tell();
    })().catch((cause) => console.error("[craidd] Unsaved files are not checked when this window closes:", cause));
    return () => { disposed = true; unlisten?.(); unsubscribe?.(); };
  }, []);

  const open = files !== null;
  useEffect(() => { if (open) save.current?.focus(); }, [open]);

  if (!files) return null;
  const close = async (saveFirst: boolean) => {
    setSaving(true);
    setError(null);
    try {
      if (saveFirst) await prepareOwnWindow("save-all");
      await answer(true);
    } catch (cause) {
      setError(String(cause).replace(/^Error: /, ""));
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50"
      onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape" && !saving) setFiles(null); }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="close-guard-title" className="w-[440px] bg-zinc-900 border border-zinc-700 rounded-lg shadow-2xl overflow-hidden">
        <div id="close-guard-title" className="px-4 py-3 border-b border-zinc-800 text-sm text-zinc-200 font-medium">Unsaved files</div>
        <div className="px-4 py-4 text-xs text-zinc-400 leading-5">
          Save {files.length === 1 ? "this file" : `these ${files.length} files`} before closing the window?
          <ul className="mt-2 max-h-40 overflow-auto">
            {files.map((file) => <li key={file.path} title={file.path} className="truncate text-zinc-200 font-mono">{file.name}{file.deleted ? " (deleted on disk)" : ""}</li>)}
          </ul>
          {error && <p role="alert" className="mt-3 text-red-400">{error}</p>}
        </div>
        <div className="px-4 py-3 border-t border-zinc-800 flex justify-end gap-2">
          <button type="button" disabled={saving} onClick={() => setFiles(null)} className="px-3 py-1 rounded text-xs text-zinc-300 hover:bg-zinc-800">Cancel</button>
          <button type="button" disabled={saving} onClick={() => void close(false)} className="px-3 py-1 rounded text-xs text-zinc-300 hover:bg-red-800">Don't Save</button>
          <button type="button" disabled={saving} ref={save} onClick={() => void close(true)} className="px-3 py-1 rounded text-xs bg-blue-700 hover:bg-blue-600 text-white">{saving ? "Saving…" : files.length === 1 ? "Save" : "Save All"}</button>
        </div>
      </div>
    </div>
  );
}
