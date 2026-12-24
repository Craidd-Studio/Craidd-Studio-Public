# Results: LSP Stage 4, slice 2 — project-wide rename

[Design](design-lsp-stage-4-typescript.md) · [Slice 1 results](results-lsp-stage-4-slice-1.md) · [Server qualification](results-lsp-stage-4-qualification.md) · [UI harness](../../../../tests/ui/README.md)

**Status:** **Built, and corrected after the [final verification](verification-lsp-stage-4-slice-2.md) failed it on two faults; the corrections wait for the lead's review.** F2 renames a TypeScript or JavaScript name across its project (S4-7c). It lists the files first, changes all of them or none, and can be reverted.

**Tested:** 24 December 2026, Arch Linux, TypeScript 7.1.2, the embedded debug build, on a private headless display. Nothing here was checked by a person using the IDE.

---

## What a user gets

1. **F2**, or **Rename Symbol** in the context menu, opens a dialog. Craidd checks the new name itself, because the server accepts invalid ones.
2. **Show changes** lists every file and its number of edits. Nothing has changed yet, and Cancel leaves it that way.
3. **Rename** edits open files in the editor, unsaved, and writes the others to disk.
4. A panel then says what was done. Undo works in each open file separately. **Revert rename** puts back every file, open or not.

Without a server the dialog says why. Rust and C++ have no rename: F2 does nothing there, and neither server is told that Craidd supports it.

## Corrections after the final verification

**CommonJS (fault 1).** For `module.exports = { thrice }`, the server writes `{ thrice: triple }` whichever was renamed, the property or the function. Asked at a use such as `lib.thrice`, it renames only the property, so nothing is called `triple`.

- **Corrected, not refused.** Craidd asks the server again at that shorthand, where it always means the function. If those edits are not in the first answer, only the property was renamed, and `{ triple: thrice }` is written. If the server does not answer, the rename is refused.
- **`exports.thrice = …` is refused**, from the use and from the export line. The server does not list its uses in other files, so there is no complete list to work from. Renaming the function itself still works.
- **Found on the way, TypeScript included:** asked at `{ thrice }` where `thrice` is imported, the server renamed the import but not its export. Craidd now asks at the import instead.

**Byte-order mark (fault 2).** Craidd kept the mark in the tab's stored text, but Monaco drops it from the text of a new editor. The two differed from the moment a file was opened. Without the fix:

| How the file came to be shown | Typed at the very start | Typed later in the file |
|---|---|---|
| First file, never left | Lost | Lost |
| Shown after another tab with **different** text | Left behind the typed character | Kept |
| Shown after another tab with the **same** text | Lost | Lost |

On a change of tab, the editor component compares the two stored texts. If they differ, it puts the whole text back, mark included, as a character on line 1. That is why the verifier's control kept the mark, and why the lead's runs, with two identical files, always lost it. A rename edits the text too, so it lost the mark in the same cases.

The code is older than rename: the lead saw the loss on `e419421`, local master, whose open and save code is the same. The mark is now kept apart from the text wherever a file is opened or reloaded, and put back wherever it is saved. The editor and the language server never see it, so line 1 keeps its columns. All 18 marked cases of the table keep it, and none of the 6 files without one gained it.

**Smaller items.** If temporary files cannot be removed after a failed rename, the message says how many and where. The result panel says that Revert does not save open files. If the open file changes under the dialog and the name has moved, the message says to press F2 again.

## When it refuses

The whole rename is refused, naming the file, and nothing is changed if:

| Case | Checked by |
|---|---|
| The name is invalid, reserved, a built-in type, or gains or loses a `#` | Node, IDE |
| A file is read-only | Rust, IDE |
| A file is outside the solution, or reached through a link that leaves it | Rust; outside also in the IDE |
| A file is in `node_modules`, `.git` or generated output | Rust; `node_modules` also in the IDE |
| The name is declared outside the solution, or in an installed package | IDE |
| A file is unsaved in another linked window | IDE |
| An open file is unsaved and also changed on disk | Node |
| The name is exported with `exports.name = …` | Node, real server, IDE |
| The open file changed and the name has moved | Node |
| An unsaved file belongs to no project this server has loaded | Node |

**Generated output** means `target`, `dist`, `build`, `out`, `.cache`, `.next` or `coverage`, at the solution's root or beside a project file. The design did not say what to do with it. Refusing is the only mechanism it gives.

A file that is open in another window **without unsaved changes** is allowed, as the design says. That window then handles it like any file changed on disk.

## All or nothing

- **The question is asked again on Rename.** If the files, the edits or any open text differ from what was shown, nothing is changed and the new list appears.
- **Each unopened file is compared once more when written.** New contents are all prepared beside their files before the first is replaced. If one replacement fails, the earlier ones go back, and any that cannot is named.
- **If writing fails, the edits in open files are taken back too.**
- **Hiding a window discards its list.** A shown window starts afresh, and an old list can no longer be applied. While a rename is being written, its unsaved edits keep the window from being hidden.
- **Revert changes nothing** if any file has changed since the rename or an open one was closed. It names the file.

## Craidd's own source

`useSolution` was renamed in the IDE on a scratch copy under `/tmp`:

| | |
|---|---|
| Size | 349 edits in 69 files: 2 open, 67 not. The qualification had 347 edits; the source has grown since |
| List shown after | 1.1–1.2 s, typing included |
| Applied in | 0.06–0.10 s |
| Type check | Clean before and after |
| Other changes | None. No file added, removed or left behind |
| Revert | Every file back as committed |

## What the server does with imports

- **Asked at a use of an import**, the server renames only that file, as `import { area as zone }`. Craidd therefore asks again at the declaration, so the result is the same from either place.
- **A file that exports the name again** becomes `export { zone as area }`. Files importing through it keep the old name. The list says so.
- **Shorthand keeps its meaning:** `{ area }` becomes `{ area: zone }`, and `const { area } = await import(…)` becomes `{ zone: area }`.
- **A default import** is renamed in its own file only.

## Automated suites

| Suite | Slice 1 | Slice 2 | After the corrections, on master |
|---|---|---|---|
| Type check | Clean | Clean | Clean |
| Node | 324 pass | 332 pass, 0 fail | 343 pass, 0 fail |
| Rust library | 407 pass, 1 fail | 411 pass, 1 fail | 413 pass, 1 fail |
| Real TypeScript, rust-analyzer and clangd (opt-in) | 7 of 7 | 7 of 7 | TypeScript 2 of 2; the others not rerun |
| Language servers in the IDE | — | 26 pass, 0 fail, 0 skipped | 28 pass, 0 fail, 0 skipped |
| Terminal, menus, titles, exit and confirmations in the IDE | — | 8 pass, 0 fail | 8 pass, 0 fail |

**Failures that are not new:**

- `ldi_pair_requires_selected_managed_debug_and_library_build_slots` and the C# debugging scenario: this machine has no `netcoredbg`.
- Two opt-in tests outside the language servers, `build_order_lab_real_tools` and `real_dap_stacks_feed_production_rust_native_binding`, fail in the same way on slice 1 (`7d950c5`).

**The verifier's scripts** `bom`, `shorthand`, `meaning`, `tabs`, `revert` and `writes` were run again. All pass but two, which stop where they did before the corrections: the file open through a link, and a script step in `writes` that times out in the same way on the uncorrected build.

**Exit and two terminal scenarios failed when five suites ran at once** in a scratch copy that was not a Git repository. Run alone, in a Git repository and on the private headless desktop, they pass. The uncorrected build gives the same results.

**Two rename scenarios failed once in the first full run.** Both were faults in the tests, which are corrected. One pressed Ctrl+S before the tab was in front: the screenshot shows the renamed text, marked unsaved. The other read the screen before the editor had repainted. All five rename scenarios then passed five times out of five.

## The Go to Definition timeout

**Not reproduced; cause unknown.** The verifier saw Go to Definition time out once in `one.ts`. These attempts did not show it:

| Attempt | Idle | Under heavy processor load |
|---|---|---|
| The whole scenario, in eight IDEs at once | 40 of 40 passed | 40 of 40 passed |
| Completion, go to line, F12, repeated in eight IDEs | 581 of 581 passed | 472 of 472 passed |

Reading the code showed no path that drops the request while the text is unchanged. The test presses F12 once, so a lost key is possible, but this is not shown. The time limit is unchanged. If it happens again, the test now reports the focus, the cursor and any editor message.

## Known limits

- Files outside every loaded TypeScript project are not searched. The dialog says so.
- Names in quotes, and new names that match a built-in type such as `string`, are refused.
- If Craidd is killed between two file replacements, some files keep the new name. Nothing resumes or reverts it.
- **A use that another program adds within about 100 ms of pressing Rename can be missed**, and keeps the old name. From about 300 ms the new list appears instead.
- Renaming from `lib.name` changes the exported property, not the function behind it, as in TypeScript.
- Revert is lost when the window is hidden, closed or starts another rename. Undo and Git remain.
- Typing in another window during the last second before writing is not seen. That window then shows its usual save conflict.
- A rename across more than 5,000 files is refused.

## Not done

- A write that fails partway was not forced in the IDE. A Rust test covers putting files back. The IDE scenario covers a file changed at the last moment.
- A read-only disk, a full disk and a network folder were not tried.
- The older Rust route from the slice 1 verification (`cargo metadata` and rust-analyzer's `rustc`) has its own job and was not touched.

## Size

About 1,450 added lines against an estimate of about 900: about 860 of product code and 590 of tests. The lead accepted about 1,420 on 24 December 2026 rather than cut tests. No new crate or npm dependency.

## Run it again

```sh
npm run test:ui:build
CRAIDD_TEST_TS7=/folder/with/tsc7 node --test --test-concurrency=1 --test-name-pattern=rename tests/ui/lsp-typescript.test.mjs
```

Set `CRAIDD_TS_RENAME` to a `.cln` in a disposable Git copy of Craidd under `/tmp` to include the real project.

---

*Last updated: 24 December 2026 (corrections after the final verification). Author: ShinkuKira21*
*This document is a record.*
