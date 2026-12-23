import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import * as tsMode from "monaco-editor/languages/features/typescript/tsMode";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TypeScriptWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { monacoAnswersFor, onMonacoAnswersChange } from "./lib/lsp/bridge";
import { configureTypescript, registerTypescriptFallback } from "./lib/lsp/monacoTypescript";

// The React wrapper otherwise downloads Monaco from a CDN. Serve the editor
// and its workers from the app bundle so the desktop CSP can stay local-only.
(self as typeof self & { MonacoEnvironment: { getWorker(moduleId: string, label: string): Worker } }).MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TypeScriptWorker();
    return new EditorWorker();
  },
};

// A language server answers for TypeScript and JavaScript; Monaco's own support speaks only where there is none.
configureTypescript(monaco.typescript);
registerTypescriptFallback(monaco, tsMode, { answers: (model) => monacoAnswersFor(monaco, model), subscribe: onMonacoAnswersChange });

loader.config({ monaco });
