// Writes the third-party notices that the Linux packages install.
//
//   npm run notices
//
// Reads only what is on this computer: cargo metadata, the licence files in the
// cargo registry and node_modules, and the Rust toolchain. The Rust crates are
// those linked into the program for Linux x86_64; the npm packages are those
// Vite puts into the frontend and its workers. Output goes to src-tauri/notices/.
//
// Where a component ships no licence text, the text downloaded from its own
// project is read from scripts/licences/ (see record.json there).
//
// It fails on a licence it does not know, on a component with no licence text
// unless scripts/notices-open.json already lists it as an open item, and on a
// downloaded text that no longer matches what is built.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, "src-tauri/notices");
const manifest = join(root, "src-tauri/Cargo.toml");
const licenceDir = join(root, "scripts/licences");
const TARGET = "x86_64-unknown-linux-gnu";
const LICENCE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense|third.?party.?notices)/i;

// Licences whose terms allow distribution inside an Apache-2.0 program. MPL-2.0
// is per-file copyleft, so those components are also listed with their source.
const ACCEPTED = new Set([
  "0BSD", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause",
  "CC0-1.0", "ISC", "MIT", "MIT-0", "MPL-2.0", "Unicode-3.0", "Unicode-DFS-2016", "Unlicense", "Zlib",
]);

// SPDX expression: AND needs both sides, OR needs one. Cargo's old "/" means OR.
export function licenceAccepted(expression, accepted = ACCEPTED) {
  const tokens = String(expression ?? "").replaceAll("/", " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const atom = () => {
    if (tokens[at] === "(") {
      at++;
      const value = either();
      at++;
      return value;
    }
    let id = tokens[at++];
    if (tokens[at] === "WITH") id += ` WITH ${tokens[(at += 2) - 1]}`;
    return accepted.has(id);
  };
  const both = () => {
    let value = atom();
    while (tokens[at] === "AND") (at++, (value = atom() && value));
    return value;
  };
  const either = () => {
    let value = both();
    while (tokens[at] === "OR") (at++, (value = both() || value));
    return value;
  };
  return tokens.length > 0 && either() && at === tokens.length;
}

function cargo(args) {
  return execFileSync("cargo", [...args, "--offline", "--locked", "--manifest-path", manifest], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function licenceTexts(dir) {
  return readdirSync(dir)
    .filter((name) => LICENCE_FILE.test(name) && statSync(join(dir, name)).isFile())
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8").replaceAll("\r\n", "\n").trim() }));
}

const readText = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n").trim();
const recordedTexts = (record, files) =>
  files.map((file) => ({ name: `${file.split("/").at(-1)}, from ${record.files[file]}`, text: readText(join(licenceDir, file)) }));

// Fills in downloaded texts for components that ship none. A crate is recorded
// by name and version. A copy inside monaco-editor carries no version of its
// own, so its record holds only for the monaco-editor version it was made for.
export function applyRecord(components, record, monacoVersion) {
  const problems = [];
  const used = new Set();
  const filled = components.map((c) => {
    const entry = record.components[label(c)];
    if (!entry || c.texts.length > 0) return c;
    used.add(label(c));
    if (entry.version && record.monacoEditor !== monacoVersion) {
      problems.push(`${label(c)}: licence recorded for monaco-editor ${record.monacoEditor}, not ${monacoVersion}`);
    }
    return {
      ...c,
      version: entry.version ?? c.version,
      licence: c.licence ?? entry.licence,
      source: entry.source ?? c.source,
      texts: recordedTexts(record, entry.files),
    };
  });
  for (const name of Object.keys(record.components)) {
    if (!used.has(name)) problems.push(`licences/record.json lists ${name}, which needs no downloaded text`);
  }
  return { components: filled, problems };
}

// Icons and fonts that are neither a crate nor an npm package.
function assets(record) {
  const devicon = readText(join(root, "public/language-icons/README.md")).match(/commit `([0-9a-f]{40})`/)[1];
  return [
    {
      kind: "icon font in monaco-editor, CC-BY-4.0, by Microsoft Corporation",
      name: "Codicons (codicon.ttf)",
      version: record.codicons.version,
      licence: record.codicons.licence,
      source: record.codicons.source,
      texts: recordedTexts(record, record.codicons.files),
    },
    {
      kind: "language and framework icons, unmodified; trademarks belong to their owners",
      name: "Devicon",
      version: devicon.slice(0, 8),
      licence: "MIT",
      source: `https://github.com/devicons/devicon/tree/${devicon}`,
      texts: licenceTexts(join(root, "public/language-icons")),
    },
  ];
}

function rustCrates() {
  const metadata = JSON.parse(cargo(["metadata", "--format-version", "1", "--filter-platform", TARGET]));
  const packages = new Map(metadata.packages.map((p) => [`${p.name} ${p.version}`, p]));
  const tree = cargo(["tree", "--target", TARGET, "--edges", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}"]);
  const keys = new Set(tree.split("\n").filter(Boolean).map((line) => line.replace(/^(\S+) v(\S+).*$/, "$1 $2")));
  keys.delete(`craidd-studio ${packages.get(metadata.resolve.root)?.version}`);
  return [...keys]
    .filter((key) => !key.startsWith("craidd-studio "))
    .map((key) => {
      const p = packages.get(key);
      if (!p) throw new Error(`cargo metadata does not describe ${key}`);
      return {
        kind: "crate",
        name: p.name,
        version: p.version,
        licence: p.license,
        source: p.repository ?? `https://crates.io/crates/${p.name}/${p.version}`,
        texts: licenceTexts(dirname(p.manifest_path)),
      };
    });
}

// Every module that ends up in the frontend, including the editor's workers.
async function bundledModules() {
  const { build } = await import("vite");
  const ids = new Set();
  const collect = {
    name: "craidd-notices",
    moduleParsed: ({ id }) => void (/\.css($|\?)/.test(id) && ids.add(id)),
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) for (const id of chunk.moduleIds ?? []) ids.add(id);
    },
  };
  await build({
    root,
    logLevel: "error",
    plugins: [collect],
    worker: { plugins: () => [collect] },
    build: { write: false },
  });
  return ids;
}

function packageName(id) {
  const parts = id.split("?")[0].split(`${sep}node_modules${sep}`);
  if (parts.length === 1) return undefined;
  const [first, second] = parts.at(-1).split(sep);
  return first.startsWith("@") ? `${first}/${second}` : first;
}

function cssImports(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return cssImports(path);
    if (!entry.name.endsWith(".css")) return [];
    return [...readFileSync(path, "utf8").matchAll(/@import\s+["']([^."'/][^"']*)["']/g)].map((m) => m[1]);
  });
}

function npmPackage(name, extra = {}) {
  const dir = join(root, "node_modules", name);
  const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  return {
    kind: "npm",
    name,
    version: json.version,
    licence: json.license,
    source: `https://www.npmjs.com/package/${name}/v/${json.version}`,
    texts: licenceTexts(dir),
    ...extra,
  };
}

async function npmPackages() {
  const ids = [...(await bundledModules())];
  const names = new Set(ids.map(packageName).filter(Boolean));
  for (const name of cssImports(join(root, "src"))) names.add(name.startsWith("@") ? name.split("/", 2).join("/") : name.split("/")[0]);
  // Vite and Rolldown add small runtime helpers as virtual modules.
  for (const tool of ["vite", "rolldown"]) if (ids.some((id) => id.startsWith(`\0${tool}`))) names.add(tool);
  // Monaco carries copies of other libraries inside its own folder.
  const vendored = new Set();
  for (const id of ids) {
    const external = id.match(/monaco-editor\/esm\/external\/((?:@[^/]+\/)?[^/]+)\//);
    if (external) vendored.add(external[1]);
    if (/monaco-editor\/esm\/vs\/.*\/dompurify\//.test(id)) names.add("dompurify");
    if (/monaco-editor\/esm\/vs\/.*\/marked\//.test(id)) names.add("marked");
  }
  const copies = [...vendored].map((name) =>
    existsSync(join(root, "node_modules", name, "package.json"))
      ? npmPackage(name)
      : { kind: "vendored in monaco-editor", name, version: "", licence: undefined, source: "monaco-editor/esm/external", texts: [] },
  );
  return [...[...names].map((name) => npmPackage(name)), ...copies];
}

function rustStandardLibrary() {
  const sysroot = execFileSync("rustc", ["--print", "sysroot"], { encoding: "utf8" }).trim();
  const found = [
    "share/doc/rust/COPYRIGHT-library.html",
    "share/licenses/rust/COPYRIGHT-library.html.rustc",
  ].map((path) => join(sysroot, path)).find(existsSync);
  if (!found) throw new Error(`the Rust toolchain at ${sysroot} has no COPYRIGHT-library.html`);
  return readFileSync(found, "utf8");
}

const label = (c) => (c.version ? `${c.name} ${c.version}` : c.name);

export function render(components, open) {
  const sorted = [...components].sort((a, b) => label(a).localeCompare(label(b), "en") || a.kind.localeCompare(b.kind));
  const texts = new Map();
  for (const c of sorted) {
    for (const { name, text } of c.texts) {
      if (!texts.has(text)) texts.set(text, []);
      texts.get(text).push(`${label(c)} (${name})`);
    }
  }
  const rule = "=".repeat(72);
  const missing = sorted.filter((c) => c.texts.length === 0);
  const mpl = sorted.filter((c) => String(c.licence).includes("MPL-2.0") && !licenceAccepted(c.licence, new Set([...ACCEPTED].filter((l) => l !== "MPL-2.0"))));
  return [
    "Craidd Studio: third-party notices",
    "",
    "Craidd Studio is licensed under Apache-2.0 (see LICENSE). It is built with the",
    "components below, each under its own licence. The Rust standard library is",
    "covered by RUST-STANDARD-LIBRARY.html beside this file.",
    "",
    rule, "OPEN ITEMS", rule,
    ...(open.length + missing.length ? [] : ["None."]),
    ...open.map((item) => `- ${item}`),
    ...missing.map((c) => `- No licence text found: ${label(c)} (${c.licence ?? "no licence declared"}), ${c.source}`),
    "",
    rule, "MPL-2.0 COMPONENTS, unmodified; their source is available at", rule,
    ...mpl.map((c) => `- ${label(c)}: ${c.source}`),
    "",
    rule, "CRAIDD STUDIO ARTWORK", rule,
    "The application icon, app-craidd-icon.svg and CHeart.svg were made for",
    "Craidd Studio in Photopea, with inspiration from AI. desktop-app.svg is a",
    "plain window drawn for Craidd Studio.",
    "",
    rule, "COMPONENTS", rule,
    ...sorted.map((c) => `- ${label(c)} [${c.kind}] ${c.licence ?? "not declared"}`),
    "",
    rule, "LICENCE TEXTS", rule,
    ...[...texts].flatMap(([text, users]) => ["", "-".repeat(72), ...users.map((u) => `Applies to: ${u}`), "-".repeat(72), text]),
    "",
  ].join("\n");
}

async function main() {
  const known = JSON.parse(readFileSync(join(root, "scripts/notices-open.json"), "utf8"));
  const record = JSON.parse(readFileSync(join(licenceDir, "record.json"), "utf8"));
  const monaco = JSON.parse(readFileSync(join(root, "node_modules/monaco-editor/package.json"), "utf8")).version;
  const { components, problems } = applyRecord([...rustCrates(), ...(await npmPackages())], record, monaco);
  if (record.monacoEditor !== monaco) problems.push(`licences/record.json is for monaco-editor ${record.monacoEditor}, not ${monaco}`);
  for (const c of components) {
    // A vendored copy with no declared licence is covered by the missing-text rule.
    if (c.licence !== undefined && !licenceAccepted(c.licence)) problems.push(`licence not accepted: ${label(c)}: ${c.licence}`);
    if (c.texts.length === 0 && !known.missingText.includes(label(c))) problems.push(`no licence text: ${label(c)}`);
    if (c.licence === undefined && c.texts.length > 0) problems.push(`no licence declared: ${label(c)}`);
  }
  for (const name of known.missingText) {
    if (!components.some((c) => label(c) === name && c.texts.length === 0)) problems.push(`notices-open.json lists ${name}, which is no longer missing`);
  }
  if (problems.length) throw new Error(`third-party notices:\n  ${problems.join("\n  ")}`);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "THIRD-PARTY-NOTICES.txt"), render([...components, ...assets(record)], known.questions));
  writeFileSync(join(outDir, "RUST-STANDARD-LIBRARY.html"), rustStandardLibrary());
  const count = (kind) => components.filter((c) => c.kind === kind).length;
  console.log(
    `notices: ${count("crate")} crates, ${components.length - count("crate")} npm components, ` +
      `${known.missingText.length} without a licence text, ${known.questions.length} open questions`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
