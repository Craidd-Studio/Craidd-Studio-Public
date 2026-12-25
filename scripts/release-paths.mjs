// Keeps the builder's folders out of release files: neutral names for the
// compiler, and a check that none of the real paths are left in a package.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const SEPARATOR = "\x1f"; // CARGO_ENCODED_RUSTFLAGS: paths may hold spaces.

export function buildFolders(root, env = process.env) {
  const home = env.HOME || homedir();
  // rustc applies the last matching mapping, so the general one comes first.
  return [
    { label: "the home folder", path: home, name: "/home/builder" },
    { label: "the Cargo home", path: env.CARGO_HOME || join(home, ".cargo"), name: "/cargo" },
    { label: "the rustup home", path: env.RUSTUP_HOME || join(home, ".rustup"), name: "/rustup" },
    { label: "the checkout", path: root, name: "/craidd-studio" },
  ].flatMap((folder) => {
    const real = existsSync(folder.path) ? realpathSync(folder.path) : folder.path;
    return [...new Set([folder.path, real])].filter((path) => path.length > 1).map((path) => ({ ...folder, path }));
  });
}

// The caller's flags are kept, ahead of the mappings.
export function remappedFlags(folders, env = process.env) {
  const own =
    env.CARGO_ENCODED_RUSTFLAGS !== undefined
      ? env.CARGO_ENCODED_RUSTFLAGS.split(SEPARATOR)
      : (env.RUSTFLAGS ?? "").split(/\s+/);
  const flags = [...own.filter(Boolean), ...folders.map((f) => `--remap-path-prefix=${f.path}=${f.name}`)];
  return { flags: own.filter(Boolean), encoded: flags.join(SEPARATOR) };
}

// Text with any build folder replaced by its neutral name.
export function neutral(text, folders) {
  return [...folders].sort((a, b) => b.path.length - a.path.length).reduce((out, f) => out.replaceAll(f.path, f.name), text);
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return entry.isFile() ? [path] : [];
  });
}

// Unpacks a .deb or .rpm, and the archives inside a .deb, with bsdtar.
function unpack(archive, into) {
  mkdirSync(into, { recursive: true });
  execFileSync("bsdtar", ["-xf", archive, "-C", into]);
  for (const name of readdirSync(into)) {
    if (/^(control|data)\.tar/.test(name)) unpack(join(into, name), join(into, name.split(".")[0]));
  }
}

// Every build folder found in the program or in any file of any package,
// including a package's own headers. An empty list means none.
export function findLeaks(programs, packages, folders) {
  const scratch = mkdtempSync(join(tmpdir(), "craidd-leaks-"));
  try {
    const targets = [...programs, ...packages].map((path) => ({ path, shown: path.split("/").at(-1) }));
    packages.forEach((pkg, i) => {
      const into = join(scratch, String(i));
      unpack(pkg, into);
      for (const path of files(into)) targets.push({ path, shown: `${pkg.split("/").at(-1)}: ${path.slice(into.length + 1)}` });
    });
    return targets.flatMap(({ path, shown }) => {
      if (statSync(path).size === 0) return [];
      const bytes = readFileSync(path);
      return folders.filter((f) => bytes.includes(f.path)).map((f) => `${shown} contains ${f.label}`);
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
