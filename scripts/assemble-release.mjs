// Assembles the files of a GitHub release from a clean checkout.
//
//   npm run release:assemble [-- options]
//
//   --tag vX.Y.Z   require every version file to match this tag, and the pinned
//                  Rust, Node and npm versions (otherwise a difference is a warning)
//   --offline      build from the npm cache and cargo registry only
//   --check        run the refusals and stop before building
//   --root DIR     work on another checkout
//
// The compiler gets neutral names for the home, Cargo, rustup and checkout
// folders, and the run fails if a real one is left in the program or a package.
//
// Output goes to release-out/X.Y.Z/: the packages under their release names,
// SHA256SUMS and a provenance record. It only reads from git. It does not push,
// tag, upload or publish. Exit code: 0 done, 1 refused or failed, 2 wrong usage.
// Set CARGO_BUILD_JOBS to limit the build.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFolders, findLeaks, neutral, remappedFlags } from "./release-paths.mjs";
import { pinnedTools, toolMismatches } from "./release-tools.mjs";

// The formats of a release. Change this line to add or drop one.
const FORMATS = ["deb", "rpm"];
// How each format's asset is named (docs/releases/policy-shipping.md, section 4).
const ASSET_NAME = {
  deb: (v) => `craidd-studio_${v}_amd64.deb`,
  rpm: (v) => `craidd-studio-${v}-1.x86_64.rpm`,
  appimage: (v) => `craidd-studio-${v}-x86_64.AppImage`,
};

const scripts = fileURLToPath(new URL(".", import.meta.url));
const USAGE = "usage: assemble-release.mjs [--tag vX.Y.Z] [--offline] [--check] [--root DIR]";

function parse(args) {
  const options = { root: join(scripts, ".."), offline: false, check: false, tag: undefined };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--offline") options.offline = true;
    else if (args[i] === "--check") options.check = true;
    else if (args[i] === "--tag" && /^v\d+\.\d+\.\d+$/.test(args[i + 1] ?? "")) options.tag = args[++i];
    else if (args[i] === "--root" && args[i + 1]) options.root = args[++i];
    else return undefined;
  }
  return options;
}

const options = parse(process.argv.slice(2));
if (!options) {
  console.error(USAGE);
  process.exit(2);
}
const { root } = options;
const output = (command, args) => execFileSync(command, args, { cwd: root, encoding: "utf8" }).trim();
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function requireCleanTree() {
  const changes = output("git", ["status", "--porcelain", "--untracked-files=all"]);
  if (changes) throw new Error(`the tree is not clean:\n${changes}`);
}

// Returns the version. Every version tag on this commit must agree with it.
function requireVersions() {
  const headTags = output("git", ["tag", "--points-at", "HEAD"]).split("\n").filter((t) => /^v\d/.test(t));
  const tags = [...new Set([...headTags, ...(options.tag ? [options.tag] : [])])];
  if (options.tag && output("git", ["tag", "--list", options.tag]) && !headTags.includes(options.tag)) {
    throw new Error(`tag ${options.tag} exists but is not on this commit`);
  }
  const check = (...args) => {
    try {
      return execFileSync(process.execPath, [join(scripts, "release-version.mjs"), "check", ...args, "--root", root], {
        encoding: "utf8",
        stdio: "pipe",
      });
    } catch (error) {
      throw new Error(String(error.stderr).trim() || error.message);
    }
  };
  tags.forEach((tag) => check(tag));
  return { version: check().split(" ")[1].replace(/:$/, ""), headTags };
}

function build(targetDir, rustflags) {
  const commands = [
    ["npm", ["ci", ...(options.offline ? ["--offline"] : [])]],
    ["npm", ["run", "tauri", "build", "--", "--bundles", FORMATS.join(","), "--", "--locked", ...(options.offline ? ["--offline"] : [])]],
  ];
  // Cargo's own offline switch also reaches the notices step of the bundler.
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: targetDir,
    CARGO_ENCODED_RUSTFLAGS: rustflags,
    ...(options.offline ? { CARGO_NET_OFFLINE: "true" } : {}),
  };
  for (const [command, args] of commands) execFileSync(command, args, { cwd: root, env, stdio: "inherit" });
  return commands.map(([command, args]) => `${command} ${args.join(" ")}`);
}

function highestGlibc(binary) {
  try {
    const versions = execFileSync("objdump", ["-T", binary], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .match(/GLIBC_\d+(\.\d+)+/g);
    return versions.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
  } catch {
    return "not checked (objdump unavailable)";
  }
}

function distribution() {
  const file = "/etc/os-release";
  return (existsSync(file) && readFileSync(file, "utf8").match(/^PRETTY_NAME="?([^"\n]*)/m)?.[1]) || "unknown";
}

function main() {
  if (process.arch !== "x64" || process.platform !== "linux") throw new Error("releases are built on Linux x86_64 only");
  for (const format of FORMATS) if (!ASSET_NAME[format]) throw new Error(`no asset name for format ${format}`);
  requireCleanTree();
  const { version, headTags } = requireVersions();
  const outDir = join(root, "release-out", version);
  if (existsSync(outDir) && readdirSync(outDir).length) throw new Error(`release-out/${version} already exists; move or delete it`);
  const commit = output("git", ["rev-parse", "HEAD"]);
  if (options.check) return console.log(`ready: version ${version} at ${commit}`);

  const other = toolMismatches(pinnedTools(root), {
    rustc: output("rustc", ["--version"]).split(" ")[1],
    node: process.versions.node,
    npm: output("npm", ["--version"]),
  });
  if (other.length && options.tag) throw new Error(`other tool versions:\n  ${other.join("\n  ")}`);
  for (const line of other) console.warn(`warning: ${line}`);

  // A target folder of its own, empty, so nothing from earlier builds is released.
  const targetDir = join(root, "src-tauri/target/release-assembly");
  rmSync(targetDir, { recursive: true, force: true });
  const folders = buildFolders(root);
  const rustflags = remappedFlags(folders);
  execFileSync("bsdtar", ["--version"], { stdio: "ignore" }); // needed by the check below
  const commands = build(targetDir, rustflags.encoded);
  requireCleanTree();
  if (output("git", ["rev-parse", "HEAD"]) !== commit) throw new Error("the commit changed during the build");

  const built = FORMATS.map((format) => {
    const folder = join(targetDir, "release/bundle", format);
    const found = readdirSync(folder).filter((name) => name.toLowerCase().endsWith(`.${format}`));
    if (found.length !== 1) throw new Error(`expected one ${format} file, found ${found.length}`);
    return { format, path: join(folder, found[0]) };
  });
  const program = join(targetDir, "release/craidd-studio");
  const leaks = findLeaks([program], built.map((b) => b.path), folders);
  if (leaks.length) throw new Error(`build paths are left in the files:\n  ${leaks.join("\n  ")}`);

  mkdirSync(outDir, { recursive: true });
  const assets = built.map(({ format, path: from }) => {
    const name = ASSET_NAME[format](version);
    const path = join(outDir, name);
    copyFileSync(from, path);
    return { name, size: statSync(path).size, hash: sha256(path) };
  });
  writeFileSync(join(outDir, "SHA256SUMS"), assets.map((a) => `${a.hash}  ${a.name}\n`).join(""));
  execFileSync("sha256sum", ["--check", "--strict", "SHA256SUMS"], { cwd: outDir, stdio: "inherit" });

  const open = JSON.parse(readFileSync(join(root, "scripts/notices-open.json"), "utf8"));
  const record = [
    `Craidd Studio ${version}: build provenance`,
    "A record of how these files were built. It is not a signature or proof.",
    "The packages are not signed.",
    "",
    `commit: ${commit}`,
    `tag on this commit: ${headTags.join(", ") || "none (a test build, not a release)"}`,
    "tree: clean before and after the build",
    `built (UTC): ${new Date().toISOString()}`,
    `build system: ${distribution()}, Linux ${release()}, x86_64`,
    `rustc: ${output("rustc", ["--version"])}`,
    `cargo: ${output("cargo", ["--version"])}`,
    `node: ${process.version}`,
    `npm: ${output("npm", ["--version"])}`,
    `pinned tool versions: ${other.length ? `NOT followed: ${other.join("; ")}` : "followed"}`,
    `tauri CLI: ${output("npm", ["run", "--silent", "tauri", "--", "--version"])}`,
    `package-lock.json sha256: ${sha256(join(root, "package-lock.json"))}`,
    `src-tauri/Cargo.lock sha256: ${sha256(join(root, "src-tauri/Cargo.lock"))}`,
    `highest glibc symbol in the program: ${highestGlibc(program)}`,
    `open notice items: ${open.missingText.length} components without a licence text, ${open.questions.length} questions`,
    "",
    "commands (CARGO_TARGET_DIR: a new empty folder):",
    ...commands.map((c) => `  ${c}`),
    "",
    "path remapping (rustc --remap-path-prefix, later entries win):",
    ...[...new Set(folders.map((f) => `  ${f.label} -> ${f.name}`))],
    `the caller's own rustc flags: ${neutral(rustflags.flags.join(" "), folders) || "none"}`,
    "checked: none of those folders' paths is in the program or in either package",
    "",
    "assets (bytes, sha256, name):",
    ...assets.map((a) => `  ${a.size}  ${a.hash}  ${a.name}`),
    "",
  ].join("\n");
  writeFileSync(join(outDir, `craidd-studio-${version}-provenance.txt`), record);
  rmSync(targetDir, { recursive: true, force: true });
  console.log(`release files are in release-out/${version}/. Nothing was pushed, tagged or uploaded.`);
}

try {
  main();
} catch (error) {
  console.error(`release not assembled: ${error.message}`);
  process.exit(1);
}
