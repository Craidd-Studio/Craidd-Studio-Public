import { create } from "zustand";
import type { Applied, RenameHost, RenameTarget } from "../lib/lsp/rename";

/** The rename dialog and, after a rename, what it did and the way back. One of each per window. */
interface RenameState {
  host: RenameHost | null;
  dialog: { target: RenameTarget } | { reason: string } | null;
  applied: Applied | null;
  close(): void;
}

export const useRename = create<RenameState>((set) => ({
  host: null, dialog: null, applied: null,
  close: () => set({ dialog: null }),
}));

