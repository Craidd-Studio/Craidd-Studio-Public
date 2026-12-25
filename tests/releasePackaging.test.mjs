import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { applyRecord, licenceAccepted, render } from "../scripts/third-party-notices.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const { bundle, identifier } = JSON.parse(read("src-tauri/tauri.conf.json"));
const { deb, rpm } = bundle.linux;

test("both packages have the same launcher, metadata and licence files", () => {
  assert.equal(rpm.desktopTemplate, deb.desktopTemplate);
  const sources = (files) => Object.values(files).sort();
  assert.deepEqual(sources(rpm.files), sources(deb.files));
  for (const files of [deb.files, rpm.files]) {
    assert.equal(files["/usr/share/applications/craidd-studio.desktop"], "linux/craidd-studio.desktop");
    assert.ok(Object.values(files).includes("../LICENSE"));
  }
});

test("removing the rpm takes away its own licence folder, and only that", () => {
  const folders = new Set(Object.keys(rpm.files).filter((file) => file.includes("/craidd-studio/")).map((file) => file.replace(/\/[^/]*$/, "")));
  const removed = read(`src-tauri/${rpm.postRemoveScript}`).split("\n").filter((line) => line && !line.startsWith("#"));
  assert.deepEqual(removed, [...folders].map((folder) => `rmdir ${folder} 2>/dev/null || :`));
});

test("Apache-2.0 is declared everywhere and the AppStream file matches", () => {
  assert.equal(bundle.license, "Apache-2.0");
  assert.equal(JSON.parse(read("package.json")).license, "Apache-2.0");
  assert.match(read("src-tauri/Cargo.toml"), /^license = "Apache-2\.0"$/m);
  const metainfo = read(`src-tauri/linux/${identifier}.metainfo.xml`);
  assert.ok(metainfo.includes(`<id>${identifier}</id>`));
  assert.ok(metainfo.includes("<project_license>Apache-2.0</project_license>"));
});

test("no email address is published", () => {
  const metainfo = read(`src-tauri/linux/${identifier}.metainfo.xml`);
  for (const text of [JSON.stringify({ ...bundle, icon: undefined }), metainfo]) assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.\w+/);
});

test("licence expressions", () => {
  for (const ok of ["MIT", "MIT/Apache-2.0", "Apache-2.0 AND MIT", "(MIT OR GPL-3.0) AND Unicode-3.0", "Apache-2.0 WITH LLVM-exception"]) {
    assert.equal(licenceAccepted(ok), true, ok);
  }
  for (const no of ["GPL-3.0", "MIT AND GPL-3.0", "Apache-2.0 WITH Classpath-exception-2.0", "", undefined, "SEE LICENSE IN x"]) {
    assert.equal(licenceAccepted(no), false, String(no));
  }
});

test("notices list open items and share identical texts", () => {
  const component = (name, texts) => ({ kind: "npm", name, version: "1.0.0", licence: "MIT", source: "here", texts });
  const same = [{ name: "LICENSE", text: "same words" }];
  const out = render([component("b", same), component("a", same), component("c", [])], ["a question"]);
  assert.equal(out.split("same words").length, 2);
  assert.match(out, /- a question\n- No licence text found: c 1\.0\.0/);
});

test("every downloaded licence text is on disk and pinned to a commit", () => {
  const record = JSON.parse(read("scripts/licences/record.json"));
  const used = [...Object.values(record.components), record.codicons].flatMap((entry) => entry.files);
  for (const file of used) {
    assert.match(record.files[file], /^https:\/\/raw\.githubusercontent\.com\/.+\/[0-9a-f]{40}\//, file);
    assert.ok(read(`scripts/licences/${file}`).length > 100, file);
  }
});

test("a downloaded licence text does not outlive the version it was taken for", () => {
  const record = { monacoEditor: "1.0.0", files: {}, components: { lib: { version: "2.0.0", licence: "MIT", files: [] } } };
  const lib = { kind: "vendored", name: "lib", version: "", licence: undefined, source: "x", texts: [] };
  assert.deepEqual(applyRecord([lib], record, "1.0.0").problems, []);
  assert.match(applyRecord([lib], record, "1.0.1").problems[0], /recorded for monaco-editor 1\.0\.0/);
  assert.match(applyRecord([], record, "1.0.0").problems[0], /needs no downloaded text/);
});
