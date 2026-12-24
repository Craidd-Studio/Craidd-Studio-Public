// Keeps the Craidd Studio version in step across the five files that store it.
//
//   npm run version:check               all files agree
//   npm run version:check -- vX.Y.Z     all files agree and match the tag
//   npm run version:set -- X.Y.Z        set every file
//
// --root DIR works on another copy of the repository. Exit code: 0 in step,
// 1 mismatch or unreadable file, 2 wrong usage. Nothing is committed or tagged.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PART = "(?:0|[1-9]\\d*)";
const VERSION = new RegExp(`^${PART}\\.${PART}\\.${PART}$`);
const USAGE = "usage: release-version.mjs check [vX.Y.Z] | set X.Y.Z [--root DIR]";

// Each pattern captures the text before the version, then the version. The files
// are edited in place as text so that nothing else in them changes.
const topLevelJson = /^(  "version"\s*:\s*")([^"]*)/m;
const PLACES = [
  { file: "package.json", pattern: topLevelJson },
  { file: "package-lock.json", pattern: topLevelJson },
  {
    file: "package-lock.json",
    label: 'package-lock.json packages[""]',
    pattern: /("packages"\s*:\s*\{\s*""\s*:\s*\{[^{}]*?"version"\s*:\s*")([^"]*)/,
  },
  { file: "src-tauri/tauri.conf.json", pattern: topLevelJson },
  { file: "src-tauri/Cargo.toml", pattern: /(^\[package\]\r?\n(?:(?!\[).*\r?\n)*?version\s*=\s*")([^"]*)/m },
  { file: "src-tauri/Cargo.lock", pattern: /(^name = "craidd-studio"\r?\nversion = ")([^"]*)/m },
];

function readPlaces(root) {
  const texts = new Map();
  const found = PLACES.map(({ file, label = file, pattern }) => {
    if (!texts.has(file)) texts.set(file, readFileSync(join(root, file), "utf8"));
    const version = pattern.exec(texts.get(file))?.[2];
    if (version === undefined) throw new Error(`${label}: no version found`);
    return { file, label, pattern, version };
  });
  return { texts, found };
}

function check(root, tag) {
  const { found } = readPlaces(root);
  const expected = tag === undefined ? found[0].version : tag.slice(1);
  const source = tag === undefined ? found[0].label : `tag ${tag}`;
  const wrong = found.filter(({ version }) => version !== expected);
  if (wrong.length) {
    const lines = wrong.map(({ label, version }) => `  ${label}: ${version}`);
    throw new Error(`version mismatch, ${source} says ${expected}:\n${lines.join("\n")}`);
  }
  if (!VERSION.test(expected)) throw new Error(`${expected} is not MAJOR.MINOR.PATCH`);
  return expected;
}

function set(root, version) {
  // Every place is found and replaced in memory before any file is written.
  const { texts, found } = readPlaces(root);
  for (const { file, pattern } of found) {
    texts.set(file, texts.get(file).replace(pattern, (_, before) => before + version));
  }
  for (const [file, text] of texts) writeFileSync(join(root, file), text);
  return check(root);
}

const args = process.argv.slice(2);
let root = fileURLToPath(new URL("..", import.meta.url));
const at = args.indexOf("--root");
if (at !== -1) root = args.splice(at, 2)[1];
const [command, value, ...extra] = args;
const valid =
  root !== undefined &&
  extra.length === 0 &&
  ((command === "check" && (value === undefined || (value.startsWith("v") && VERSION.test(value.slice(1))))) ||
    (command === "set" && VERSION.test(value ?? "")));

if (!valid) {
  console.error(USAGE);
  process.exit(2);
}
try {
  if (command === "set") console.log(`version set to ${set(root, value)}`);
  else console.log(`version ${check(root, value)}: ${PLACES.length} places in step`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
