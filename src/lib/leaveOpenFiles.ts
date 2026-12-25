import { useSolution } from "../store/solutionStore";
import { confirmAction } from "./confirmAction";

/** Before this window opens something else, which closes its files without saving. */
export async function mayLeaveOpenFiles(): Promise<boolean> {
  const names = useSolution.getState().tabs.flatMap((tab) => tab.kind === "file" && tab.dirty ? [tab.name] : []);
  return names.length === 0 || await confirmAction(`These files have unsaved changes, which will be lost: ${names.join(", ")}`, "Discard changes");
}
