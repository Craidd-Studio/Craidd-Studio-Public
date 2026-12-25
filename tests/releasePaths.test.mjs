import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildFolders, findLeaks, neutral, remappedFlags } from "../scripts/release-paths.mjs";

const scratch = mkdtempSync(join(tmpdir(), "craidd-paths-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const env = { HOME: "/home/some one" };
const folders = buildFolders("/work/Desktop Development/studio", env);

test("the mappings follow the caller's flags, specific folders last", () => {
  const { flags, encoded } = remappedFlags(folders, { RUSTFLAGS: " -C  debuginfo=0 " });
  assert.deepEqual(flags, ["-C", "debuginfo=0"]);
  assert.deepEqual(encoded.split("\x1f"), [
    "-C",
    "debuginfo=0",
    "--remap-path-prefix=/home/some one=/home/builder",
    "--remap-path-prefix=/home/some one/.cargo=/cargo",
    "--remap-path-prefix=/home/some one/.rustup=/rustup",
    "--remap-path-prefix=/work/Desktop Development/studio=/craidd-studio",
  ]);
  const already = remappedFlags(folders, { CARGO_ENCODED_RUSTFLAGS: "--cfg\x1fx", RUSTFLAGS: "-g" });
  assert.deepEqual(already.flags, ["--cfg", "x"]);
});

test("recorded flags lose their real paths", () => {
  assert.equal(neutral("-L/home/some one/.cargo/x -L/home/some one/y", folders), "-L/cargo/x -L/home/builder/y");
});

test("a build folder in the program or inside a package is found", () => {
  // A .deb in miniature: an ar archive holding a compressed data archive.
  const tree = join(scratch, "tree/usr/share/doc");
  mkdirSync(tree, { recursive: true });
  const make = (name, text) => {
    writeFileSync(join(tree, "notes"), text);
    const dir = join(scratch, name);
    mkdirSync(dir);
    execFileSync("bsdtar", ["-czf", join(dir, "data.tar.gz"), "-C", join(scratch, "tree"), "usr"]);
    const deb = join(dir, `${name}.deb`);
    execFileSync("ar", ["rc", deb, "data.tar.gz"], { cwd: dir });
    return deb;
  };
  const program = join(scratch, "program");
  writeFileSync(program, "\0\x01panicked at /cargo/registry/src/lib.rs\0");
  assert.deepEqual(findLeaks([program], [make("clean", "nothing here")], folders), []);

  const bad = make("bad", "built in /work/Desktop Development/studio/src");
  assert.deepEqual(findLeaks([program], [bad], folders), ["bad.deb: data/usr/share/doc/notes contains the checkout"]);

  writeFileSync(program, "\0/home/some one/.cargo/registry/src/lib.rs\0");
  assert.deepEqual(findLeaks([program], [], folders), ["program contains the home folder", "program contains the Cargo home"]);
});
