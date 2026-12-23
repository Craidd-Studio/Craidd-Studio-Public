import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/releaseModel.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { releaseModel } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

/** Like Monaco: markers live in a service of their own and outlive a disposed model. */
function host(paths) {
  const models = new Map(paths.map((path) => [path, { uri: path, dispose: () => models.delete(path) }]));
  const markers = [];
  return {
    models, markers,
    Uri: { parse: (value) => value },
    editor: {
      getModel: (uri) => models.get(uri) ?? null,
      getModelMarkers: ({ resource }) => markers.filter((m) => m.resource === resource),
      setModelMarkers: (model, owner, next) => {
        for (let i = markers.length - 1; i >= 0; i--) if (markers[i].resource === model.uri && markers[i].owner === owner) markers.splice(i, 1);
        markers.push(...next.map((m) => ({ ...m, owner, resource: model.uri })));
      },
    },
  };
}

test("releasing a model removes every owner's markers for that file only", () => {
  const monaco = host(["/a.cpp", "/b.cpp"]);
  monaco.editor.setModelMarkers(monaco.models.get("/a.cpp"), "lsp:1:push", [{ message: "one" }, { message: "two" }]);
  monaco.editor.setModelMarkers(monaco.models.get("/a.cpp"), "lsp:2:pull", [{ message: "three" }]);
  monaco.editor.setModelMarkers(monaco.models.get("/b.cpp"), "lsp:1:push", [{ message: "kept" }]);
  releaseModel(monaco, "/a.cpp");
  assert.equal(monaco.models.has("/a.cpp"), false);
  assert.deepEqual(monaco.markers.map((m) => m.message), ["kept"]);
});

test("a file without a model is left alone", () => {
  const monaco = host([]);
  releaseModel(monaco, "/gone.cpp");
  assert.equal(monaco.markers.length, 0);
});
