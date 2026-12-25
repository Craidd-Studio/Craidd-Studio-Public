# Verification: LSP Stage 4 — recheck of the rename fixes

[Slice 2 verification](verification-lsp-stage-4-slice-2.md) · [Evidence](evidence/lsp-stage-4-rename-recheck/README.md)

**Verdict: PASS.** Both faults that failed slice 2 are fixed. One small CommonJS gap remains: three unusual layouts of `exports.name =` still write broken code.

**Checked:** 24 December 2026, commit `ca025fa`, by the session that found the faults. It did not write the fix. Arch Linux, TypeScript 7.1.2, debug build, private headless display. App SHA-256 `8aa682f5b364a0c911a7a0226cd1e973ede955e0306110a1b6e195a4a15a27ae`. CJB job `5125a9c2-3327-4271-94f6-cfa75750622a`.

---

## Verdicts

| Criterion | Verdict |
|---|---|
| CommonJS: works under node, or is refused with a reason | **Pass** for the listed places; see the gap below |
| Byte-order mark is kept, and never added | **Pass** |
| Other bytes unchanged; no false unsaved dot or conflict | **Pass** for CRLF and no final newline |
| All or nothing, Revert, language servers, TypeScript renames | **Pass** |

## CommonJS

The program was run with node before and after each rename.

- The case that failed (from `lib.thrice` with `module.exports = { thrice }`) now writes `{ triple: thrice }` and the program works.
- From the function, the shorthand, the require binding and a destructured use: works.
- `exports.name =`: from a use and from the definition it is refused with a reason. From a binding or a local function it works.
- `module.exports.name =`, a name used in its own file and chained exports: refused.
- `exports["name"]` and `Object.assign(module.exports, …)`: F2 refuses.
- A re-export through a second file and an exported object: works.
- 14 TypeScript shorthand, destructuring and import renames: all work.

### The gap

Renaming **from the definition** writes broken code, without a warning, for these layouts:

```js
exports
  .quad = (n) => n * 4;

exports.quad /* the main one */ = (n) => n * 4;

exports.quad
  = (n) => n * 4;
```

The other file still says `lib.quad` and throws `lib.quad is not a function`. From a use, all three are refused. The new check (`isExportsMember` in `src/lib/lsp/rename.ts`) reads only the name's own line, and allows nothing but spaces between the name and `=`. These layouts are rare.

**Later, 25 December 2026:** all three are now refused with the same message as
`exports.name =` on one line, also with comments or line ends in other places.
Tests: `tests/lspRename.test.mjs` and `tests/ui/lsp-typescript.test.mjs`.

## Byte-order mark

- Typing at the start, middle and end, with the marked file first and a plain file first, with identical and different text: 60 saved files were exact, and exact again after deleting the typed character.
- The older matrix (first file, shown again, later file) passes with identical and different text.
- Rename, save, Revert, save: exact, with either file opened first.
- Save As: the copy keeps the mark, and a plain file gains none. This includes saving onto an existing plain file.
- Reload after another program writes the file: a mark that is added or removed on disk is followed.
- Load Latest and Overwrite in the conflict dialog: the mark is kept.
- Tabs restored after hiding: saving without typing changes no file.
- No false unsaved dot or conflict appeared, after window focus either.

## Smaller items

- When temporary files cannot be removed, the message now says how many and where. The counts matched the files on disk (600 and 587).
- The result panel says that Revert does not save.

## Regression, same build

| Check | Result |
|---|---|
| Language servers in the IDE | 26 pass, 0 fail, 2 skipped (real projects) |
| Terminal and terminal clipboard | pass |
| All or nothing: forced faults during the write | 7 of 7 |
| Disk changes between the list and Rename | as at `06437ae` |
| Revert script | 8 of 8 |
| Node tests | 343 pass |
| Rust tests | 413 pass, 1 fail: `ldi_pair_…` (the lead reports it needs netcoredbg) |

## Still as before

- A use added just before Rename is pressed can be missed (slice 2, finding 3): seen again.
- Typing in a file with mixed line endings makes them all the same. A U+2028 character is removed when such a file is typed into and saved. Both were the same at `06437ae`, and neither comes from this fix.

## Not tested

- A real project.
- The diff view and the side editor with a marked file.
- A file open both under its own name and through a link: the script cannot open the link.

## For the lead to decide

Whether the three layouts need work. Nothing was repaired.

---

*Last updated: 24 December 2026 (Stage 4 rename recheck). Author: ShinkuKira21*
*This document is a record.*
