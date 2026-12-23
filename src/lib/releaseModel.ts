import type { editor, Uri } from "monaco-editor";

interface ModelHost {
  Uri: { parse(value: string): Uri };
  editor: Pick<typeof editor, "getModel" | "getModelMarkers" | "setModelMarkers">;
}

/**
 * Dispose the model of a file that has no tab any more, with its markers. Monaco keeps the markers of a disposed
 * `file` model, and the language-server bridge can only clear markers through a live model, so a closed, renamed or
 * Saved As path would otherwise keep its last errors for the life of the window.
 */
export function releaseModel(monaco: ModelHost, file: string): void {
  const model = monaco.editor.getModel(monaco.Uri.parse(file));
  if (!model) return;
  const owners = new Set(monaco.editor.getModelMarkers({ resource: model.uri }).map((marker) => marker.owner));
  for (const owner of owners) monaco.editor.setModelMarkers(model, owner, []);
  model.dispose();
}
