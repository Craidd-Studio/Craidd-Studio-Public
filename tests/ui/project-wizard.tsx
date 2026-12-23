// Browser-only fixture: the real wizard with a folder open. IPC is synthetic and only counted.
// It is never imported by the product entrypoint or production bundle.
import { createRoot } from "react-dom/client";
import "../../src/assets/styles/index.css";
import NewProjectDialog from "../../src/components/dialogs/NewProjectDialog";
import { useSolution } from "../../src/store/solutionStore";
import type { ProjectCreationPlan } from "../../src/lib/projectWizard";

const plan: ProjectCreationPlan = { token: "fixture", destination: "/lab/MyApp", solutionPath: "/lab/MyApp/MyApp.cln", solutionContent: "",
  files: [{ path: "Cargo.toml", content: "[package]" }], configurations: [], requirements: [], notes: [], nextSteps: [] };
const calls: string[] = [];
Object.assign(window, { wizardCalls: calls, __TAURI_INTERNALS__: { invoke: async (command: string) => {
  calls.push(command);
  if (command === "preview_project_creation") return plan;
  throw new Error(`Unexpected IPC: ${command}`);
} } });
useSolution.setState({ rootPath: "/lab", clnPath: null });
createRoot(document.getElementById("root")!).render(<NewProjectDialog onClose={() => {}} />);
