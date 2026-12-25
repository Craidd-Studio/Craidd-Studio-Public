import { useSolution } from "../store/solutionStore";
import { isDeletedTab, isFileTab, isUnsaved } from "../types/project";
import { confirmAction } from "./confirmAction";

/** Before this window opens something else, which closes its files without saving. */
export async function mayLeaveOpenFiles(): Promise<boolean> {
  const names = useSolution.getState().tabs.filter(isFileTab).filter(isUnsaved)
    .map((tab) => isDeletedTab(tab) ? `${tab.name} (deleted on disk)` : tab.name);
  return names.length === 0 || await confirmAction(`These files are not saved and will be lost: ${names.join(", ")}`, "Discard them");
}
