# Verification: LSP Stage 4, slice 2 — project-wide rename

[Results](results-lsp-stage-4-slice-2.md) · [Design](design-lsp-stage-4-typescript.md) · [Slice 1 verification](verification-lsp-stage-4-slice-1.md) · [Evidence](evidence/lsp-stage-4-slice-2-verification/README.md)

**Verdict: FAIL.** A rename can write broken code (CommonJS) and can drop a file's byte-order mark, which Revert does not bring back. No case lost unsaved typing or wrote over an unsaved file.

**Checked:** 24 December 2026, commit `06437ae`, by a session that did not write the code. Arch Linux, TypeScript 7.1.2, debug build, private headless display. App SHA-256 `59cdc4116f48786bf5240ac22c90b78104875ee26e40566722478df1eafdb02d`. CJB job `5a727421-9219-4a9b-9aa5-bb5ac08b5c35`.

---

## Verdicts

| Criterion | Verdict |
|---|---|
| 1. Real projects: list, type check, Revert | **Pass**, with one note on type checks |
| 2. Nothing changes before Rename is pressed | **Pass** |
| 3. All or nothing when forced | **Pass** for the listed cases; two gaps (3 and 4) |
| 4. Refusals name the file | **Pass** |
| 5. Meaning is kept | **Fail** (1 and 2) |
| 6. Undo and Revert | **Fail** for the byte-order mark (2); otherwise pass |
| 7. No rename for Rust, C++ or without a server | **Pass** |
| 8. Regression | **Pass** |

## What fails

### 1. CommonJS: renaming from a use writes broken code

```js
// common.cjs
function thrice(n) { return n * 3; }
module.exports = { thrice };
```

With `need.cjs` calling `lib.thrice(2)`, F2 on that `thrice`, new name `triple`:

- `common.cjs` becomes `module.exports = { thrice: triple };`. Nothing is called `triple`.
- `need.cjs` becomes `lib.triple(2)` and `const { triple: thrice } = …`.
- The type check reports `Cannot find name 'triple'`. The dialog gives no warning.

Renaming from the function, from the shorthand in `module.exports` or from a destructured use is correct. TypeScript files are correct, `api.thrice` included. Craidd writes the server's edit text as received (`lsp/rename.rs`). Revert undoes it.

### 2. The first file opened in a window loses its byte-order mark

Open a UTF-8 file that has a mark, as the first file in the window. Rename a name it uses, then save it. The mark is gone. Revert and Save do not bring it back.

| Order opened | Mark lost in |
|---|---|
| `lf.ts` first | `lf.ts` |
| `lf2.ts` first | `lf2.ts` |
| `crlf.ts` first | `crlf.ts` |
| a file without a mark first | none |

Typing into the same files and saving keeps the mark. Files that are not open keep it. The cause was not found.

## Smaller gaps

### 3. A use added just before Rename is pressed can be missed

Another program adds a use in a file that is not on the list, then Rename is pressed. At 0 and 100 ms the rename applies, leaves that use under the old name and the type check fails. From 300 ms the new list appears instead. The same for an existing file, a new file and a new folder.

### 4. Temporary files stay behind when a folder turns unwritable mid-write

With 1,200 files, a folder was made read-only after the first file was replaced. Every file was put back, but 600 `.craidd-save-*` files stayed in that folder. The message says "Every file was put back as it was" and does not mention them. Craidd cannot delete them while the folder is read-only.

## Behaviour to know

- **A clean type check is not promised.** Renaming the `fileId` property on Craidd's source leaves other, separately declared `fileId` types behind, and the type check fails. The same happens with a class that matches an interface without saying `implements`, and with a new name that collides through `export *`. None of these warns. The first two are how TypeScript renames.
- **Revert does not save.** Open files are put back in the editor, unsaved. A file saved after the rename keeps the new name on disk until saved again. The panel closes without saying so.
- **Revert writes a file you opened afterwards and are typing in.** Your text is kept, and Save then shows "Newer version exists on disk".
- **A hide within 60 ms of a rename that edits only open files is accepted**, and the rename is lost. No file is left half renamed. Plain typing is lost the same way up to at least 150 ms, so this is older than rename. It was only forced by script.
- **Names in files outside every tsconfig stay**, as the dialog says. On Craidd's source, three files in `tests/` keep `providerAvailable`.
- **Saving an open file removes U+2028 and U+2029 and evens out mixed line endings.** It does so without any rename.

## What held

**Real projects**, each a Git copy under `/tmp`:

| Project | Renames | List matches the diff | Revert and Save |
|---|---|---|---|
| Craidd's own source | `useSolution` (357 edits, 69 files), `EditorTab`, `isFileTab`, `fileId` (29 files), `providerAvailable` | All five | Every byte back |
| Wizard Tauri project | `App`, `message` | Both | Every byte back |
| TypeScript and JavaScript | five, ES modules and CommonJS | All five | Every byte back |

**Leaving:** Escape, Cancel, Enter pressed three times, and hiding or closing the window while searching or with the list up. Nothing changed.

**Forced between the list and Rename:** a file deleted, made read-only, its folder made unwritable, its text changed, replaced by a link leaving the solution, and an open file changed on disk. Each was refused or shown as a new list. Nothing was written and nothing left behind.

**Forced during the write:** a later folder made unwritable, a later file changed, a file or folder changed while contents were being prepared. All or nothing, or the files that could not be put back were named. A failed Revert left the renamed state and worked on a second try.

**Refusals:** read-only, unsaved in another window, outside the solution, escaping link, `node_modules`, `dist`, an installed package, invalid and reserved names, no server.

**Revert refused, changing nothing,** after an outside change, a further edit, a closed tab, and unsaved text in another window.

**Open files:** background tabs and tabs restored after hiding are edited and marked unsaved. Closing one asks. Undo works in each.

**Text:** astral characters, CRLF, lone CR, no final newline, U+2028 and U+2029 (the right occurrence is renamed).

**Regression, same build:**

| Suite | Result |
|---|---|
| Language servers in the IDE | 23 pass, 0 fail, 2 skipped (real projects, covered above) |
| Terminal, on the headless desktop | 4 pass |
| Terminal clipboard | 2 pass |
| Slice 1 linked window scripts | 8 of 8 and 8 of 8 |

The first terminal run failed because the scratch build folder was not a Git repository. It passed after `git init`.

## Not tested

- A full or read-only disk, a network folder.
- A file open both under its own name and through a link: the script could not open the link in File Discovery and stopped there.
- Node and Rust unit tests: the lead ran them on `06437ae`.

## For the lead to decide

Whether 1 and 2 block local master, and whether 3 and 4 need work. Nothing was repaired.

---

*Last updated: 24 December 2026 (Stage 4 slice 2 verification). Author: ShinkuKira21*
*This document is a record.*
