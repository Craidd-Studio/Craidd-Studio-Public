import { useState } from "react";
import { useSolution } from "../../../store/solutionStore";
import type { FileNode } from "../../../types/project";
import FileTree from "../FileTree";
import MakeProjectDialog from "../../dialogs/MakeProjectDialog";
import NewFileDialog from "../../dialogs/NewFileDialog";
import NewFolderDialog from "../../dialogs/NewFolderDialog";
import DeleteConfirmDialog from "../../dialogs/DeleteConfirmDialog";
import PathActions from "../PathActions";
import { useMenuPlacement } from "../../../hooks/useMenuPlacement";
import { treeKeys } from "../../../lib/treeKeys";
import { openInSideGroup } from "../../../store/splitStore";

type DialogState =
  | { kind: "make-project"; node: FileNode }
  | { kind: "new-file"; node: FileNode }
  | { kind: "new-folder"; node: FileNode }
  | { kind: "delete"; node: FileNode }
  | null;

export default function FileDiscovery() {
  const rootPath = useSolution((s) => s.rootPath);
  const discovery = useSolution((s) => s.discovery);
  const refreshDiscovery = useSolution((s) => s.refreshDiscovery);
  const renamePath = useSolution((s) => s.renamePath);
  const requestRename = useSolution((s) => s.requestRename);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; node: FileNode } | null>(null);
  const ctxPlacement = useMenuPlacement(ctxMenu?.x ?? 0, ctxMenu?.y ?? 0, ctxMenu);
  const [dialog, setDialog] = useState<DialogState>(null);

  const absPathFor = (node: FileNode) => {
    if (!rootPath) return "";
    const base = rootPath.replace(/\/+$/, "");
    const rel = node.path;
    if (!rel || rel === ".") return base;
    return `${base}/${rel.replace(/^\/+/, "")}`;
  };

  const handleRenameCommit = async (node: FileNode, newName: string) => {
    if (!rootPath) return;
    const oldAbs = absPathFor(node);
    const parentAbs = oldAbs.slice(0, oldAbs.lastIndexOf("/"));
    const newAbs = `${parentAbs}/${newName}`;
    try {
      await renamePath(oldAbs, newAbs);
    } catch (err) {
      console.error("[craidd] inline rename failed:", err);
      // The tree refresh will restore the old name; log for now.
    }
  };

  return (
    <div className="flex flex-col min-h-0 border-t border-zinc-800" style={{ flex: "1 1 45%" }}>
      <div className="h-8 px-3 flex items-center gap-2 border-b border-zinc-800 bg-zinc-900 shrink-0">
        <span className="text-[11px] font-semibold text-zinc-300 uppercase tracking-wide">File Discovery</span>
        <span className="ml-auto text-[10px] text-zinc-600 normal-case">on disk</span>
        <button title="Refresh" onClick={() => refreshDiscovery()}
                className="p-1 rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <path d="M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" />
          </svg>
        </button>
      </div>
      <div {...treeKeys("File Discovery")} className="flex-1 overflow-y-auto scroll-thin py-1 outline-none">
        {!discovery || !rootPath ? (
          <div className="px-3 py-6 text-[12px] text-zinc-600 text-center">Nothing loaded.</div>
        ) : (
          <FileTree node={discovery} depth={0} basePath={rootPath} source="discovery" defaultOpen={true}
                    onContext={(x, y, n) => setCtxMenu({ x, y, node: n })}
                    onRenameCommit={handleRenameCommit} />
        )}
      </div>

      {ctxMenu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setCtxMenu(null)} />
          <div ref={ctxPlacement.ref} style={ctxPlacement.style}
               className="fixed z-50 min-w-[220px] w-max max-w-[20rem] bg-zinc-900 border border-zinc-700 rounded shadow-2xl py-1 text-xs">
            <PathActions path={absPathFor(ctxMenu.node)} isFile={ctxMenu.node.kind !== "folder"} onDone={() => setCtxMenu(null)}
              onOpenToSide={() => openInSideGroup(absPathFor(ctxMenu.node))} />
            <div className="my-1 h-px bg-zinc-800" />
            {ctxMenu.node.kind === "folder" ? (
              <>
                <button
                  onClick={() => { setDialog({ kind: "new-file", node: ctxMenu.node }); setCtxMenu(null); }}
                  className="w-full px-3 py-1 text-left text-zinc-200 hover:bg-blue-700 hover:text-white"
                >
                  New File…
                </button>
                <button
                  onClick={() => { setDialog({ kind: "new-folder", node: ctxMenu.node }); setCtxMenu(null); }}
                  className="w-full px-3 py-1 text-left text-zinc-200 hover:bg-blue-700 hover:text-white"
                >
                  New Folder…
                </button>
                <div className="my-1 h-px bg-zinc-800" />
                <button
                  onClick={() => {
                    requestRename(absPathFor(ctxMenu.node), "discovery");
                    setCtxMenu(null);
                  }}
                  className="w-full px-3 py-1 text-left text-zinc-200 hover:bg-blue-700 hover:text-white"
                >
                  Rename…
                </button>
                <button
                  onClick={() => { setDialog({ kind: "delete", node: ctxMenu.node }); setCtxMenu(null); }}
                  className="w-full px-3 py-1 text-left text-red-300 hover:bg-red-700 hover:text-white"
                >
                  Delete
                </button>
                <div className="my-1 h-px bg-zinc-800" />
                <button
                  onClick={() => { setDialog({ kind: "make-project", node: ctxMenu.node }); setCtxMenu(null); }}
                  className="w-full px-3 py-1 text-left text-zinc-200 hover:bg-blue-700 hover:text-white"
                >
                  Make This a Project…
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    requestRename(absPathFor(ctxMenu.node), "discovery");
                    setCtxMenu(null);
                  }}
                  className="w-full px-3 py-1 text-left text-zinc-200 hover:bg-blue-700 hover:text-white"
                >
                  Rename…
                </button>
                <button
                  onClick={() => { setDialog({ kind: "delete", node: ctxMenu.node }); setCtxMenu(null); }}
                  className="w-full px-3 py-1 text-left text-red-300 hover:bg-red-700 hover:text-white"
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </>
      )}

      {dialog?.kind === "make-project" && (
        <MakeProjectDialog node={dialog.node} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "new-file" && rootPath && (
        <NewFileDialog
          parentPath={absPathFor(dialog.node)}
          projectLanguage={null}
          mode="raw"
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "new-folder" && rootPath && (
        <NewFolderDialog
          parentPath={absPathFor(dialog.node)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "delete" && rootPath && (
        <DeleteConfirmDialog
          node={dialog.node}
          basePath={rootPath}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
