import { useSolution } from "../store/solutionStore";
import { isFileTab } from "../types/project";
import type { RoutingDeps } from "./editorModelSync";

/** The store-backed routing deps. The model uri for a tab is whatever `Uri.parse(fileId)` gives, as in the bridge's `modelFor`. */
export function editorRouting(monaco: { Uri: { parse(path: string): { toString(): string } } }): RoutingDeps {
  return {
    tabs: () => useSolution.getState().tabs.filter(isFileTab),
    uriOf: (fileId) => monaco.Uri.parse(fileId).toString(),
    update: (fileId, content) => useSolution.getState().updateTabContent(fileId, content),
    subscribe: (listener) => useSolution.subscribe((state, previous) => {
      if (state.tabs === previous.tabs) return;
      const before = new Map(previous.tabs.filter(isFileTab).map((tab) => [tab.fileId, tab.content]));
      const changed = state.tabs.filter(isFileTab).filter((tab) => before.get(tab.fileId) !== tab.content).map((tab) => tab.fileId);
      if (changed.length > 0) listener(changed);
    }),
  };
}
