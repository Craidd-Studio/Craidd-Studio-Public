# Verification: LSP Stage 4, slice 1 — TypeScript and JavaScript in the IDE

[Design](design-lsp-stage-4-typescript.md) · [Implementer's results](results-lsp-stage-4-slice-1.md) · [Evidence](evidence/lsp-stage-4-slice-1-verification/README.md)

**Verdict: FAIL.** Everyday editing works. Two faults need fixing:

1. **F1.** After a linked window is hidden and shown again, the language server can hold old file text. Errors are then missing or wrong, and **a quick fix can write into the wrong lines**.
2. **F2.** Craidd **runs a `tsc` that is inside the open solution** when a folder of the solution is on `PATH`.

Checked by a session that did not write the code. No product code was changed. No person used the IDE.

## What was tested

| | |
|---|---|
| Commit | `6951b2b` (code last changed in `b6542c3`; `src`, `src-tauri` and `tests` match `6951b2b`) |
| App | Embedded debug build made in `/tmp`, offline |
| App SHA-256 | `671ea1598d46f67563df456e62fff1e7b239c7dcc6d5b09dc51877cd97a38720` |
| Machine | Arch Linux, kernel 7.3.9, private headless display (weston and Xwayland) |
| Servers | TypeScript 7.1.2 (copied from the implementer's folder), the installed rust-analyzer and clangd |
| Old compiler | TypeScript 6.0.2 |
| Implementer's suite | 10 pass, 0 fail, 1 skipped (it needs a real project): their claim is reproduced |
| Node tests | 324 pass, 0 fail |
| Rust tests | Not run again (the Lead ran them) |

## Result for each criterion

| # | Criterion | Verdict |
|---|---|---|
| 1 | The five features in `.ts`, `.tsx`, `.js` and `.jsx` | **PASS** |
| 2 | Craidd's own source, a wizard Tauri project, a plain TypeScript project | **PASS** |
| 3 | Linked windows | **FAIL** (F1) |
| 4 | Missing, old or broken setups | **PASS**, with F3 and F4 |
| 5 | Quick fixes, rename, cross-file fixes, outside changes, `npm` | **FAIL** (F1: a quick fix damages the file) |
| 6 | Rust and C/C++ rechecked | **PASS** for what slice 1 changed. F1 also happens in C++ |
| 7 | A verdict for each criterion | This table |

The brief also asked that Craidd never runs a `tsc` from inside the solution: **FAIL** (F2).

### 1. Five features — PASS

- Completion, hover, diagnostics, signature help and definition work in all four file types. Each is shown once.
- `.mts`, `.cts`, `.mjs` and `.cjs` show server errors (diagnostics only were checked).
- References (4 of 4) and file symbols list nothing twice.
- Monaco's TypeScript worker does not start beside a server.

### 2. Three kinds of project — PASS

- **Craidd's own source:** 23 files opened. No false error in the 19 files under `src`, `vite.config.ts` or the two test `.mjs` files.
  - The one error in `vite.config.ts` is real: `tsc` 6.0.3 reports it too.
  - `tests/ui/project-wizard.tsx` shows one error on a CSS import. No `tsconfig.json` includes that file, so no build checks it.
  - Server memory: 137 MB.
- **Wizard Tauri project:** before install, errors are marked provisional and the chip says to run `npm install`. After the packages arrive, no errors, with no restart. Hover, signature help, completion and definition work. rust-analyzer starts beside it.
  - `npm install --offline` failed (a package is not cached), so Craidd's own `node_modules` was copied in instead.
- **Plain projects:** pass. A JavaScript and a TypeScript project in one solution each get their own server and report their own errors.

### 3. Linked windows — FAIL

| Checked | Result |
|---|---|
| One server per window; unsaved edits stay in their window | Pass |
| Closing a window ends its server and leaves the other working | Pass |
| Hiding a window keeps its server; closing it while hidden ends it | Pass |
| Hide, show, then change a file outside Craidd | Pass |
| A file never opened, changed while hidden | Pass |
| Crash, then Restart: outside changes still noticed (one window, at once and 7 s later; two windows) | Pass |
| **An open file changed while hidden** | **Fail (F1)** |
| **A file open before hiding, changed after showing but not clicked again** | **Fail (F1)** |

Restart was only tried after a crash, which is when the button is offered.

### 4. Missing, old or broken setups — PASS

| Case | Result |
|---|---|
| No server | "language server unavailable · limited to open files"; Monaco answers |
| TypeScript 6.0.2 | Refused, with what to do; Monaco answers |
| `CRAIDD_LSP=0` | No server, no chip, Monaco answers |
| A file in no project, alone or beside a running server | No server for it, no chip, Monaco answers |
| Broken `tsconfig.json`: bad syntax, not JSON, missing `extends`, bad option | The fault is listed against `tsconfig.json`; the server stays up; fixing the file on disk recovers. The chip does not mention it |
| Missing `node_modules` | Provisional, "Run npm install"; corrects itself |
| Server killed | "crashed · limited to open files"; Restart recovers |

TypeScript 5 with `baseUrl`: the false import error appears, as accepted. The chip explains it when TypeScript 5 is in the project's `node_modules`, also through `extends`. See F3 for when it does not.

### 5. Quick fixes and safety — FAIL

| Checked | Result |
|---|---|
| Quick fix and auto-import, one undo step | Pass (implementer's suite) |
| **Quick fix after hiding and showing a window** | **Fail (F1)** |
| No Rename: F2, command palette, right-click menu, with a server, without one, `CRAIDD_LSP=0`, no project | Pass |
| No fix that edits another file, without a server | Pass. In-file fixes are offered there, so the check is not empty |
| No fix that edits another file, with a server | **Not exercised.** TypeScript 7.1.2 offered no quick fix at all at the four places tried, also when asked directly |
| Outside changes | Pass, except F1 |
| The server never runs `npm` | Pass. A logging `npm`, `npx`, `pnpm`, `yarn` and `bun` were first on `PATH`. The only calls were Craidd's own `--version` checks. Nothing asked to install |

"Change All Occurrences" (Ctrl+F2) is still in the menu. It changes text in the current file only and is not a rename of the symbol.

### 6. Rust and C/C++ — PASS, with a fault to record

- The implementer's scenario passes: five features in both, and both servers stop.
- TypeScript, rust-analyzer and clangd all end on Exit IDE, on Ctrl+Q and on a killed app. Closing one of two windows ends exactly that window's three servers.
- **C++ goes stale too** after hide and show (F1). Slice 1 did not change the file involved (`lsp/documents.rs`). This was not run on `master`. Rust was not tried.

## Failures

### F1. Old text in the server after a window is hidden and shown

**Steps (missing and wrong errors):**

1. Open a TypeScript solution in two windows. In window 2, open `src/main.ts`, which calls a function from `src/util.ts`.
2. From window 1, hide window 2.
3. Outside Craidd (or by `git switch`), add three comment lines at the top of `main.ts` and give the constant a wrong type.
4. Show window 2.

**Expected:** a type error on line 5.

**Seen:** the editor shows the new text, but there are no errors and no hover ([screenshot](evidence/lsp-stage-4-slice-1-verification/screenshots/01-parked-stale.png)). Typing one correct line then gives four errors such as `',' expected` on line 3, which is a comment ([screenshot](evidence/lsp-stage-4-slice-1-verification/screenshots/02-parked-stale-after-typing.png)).

**Steps (quick fix damages the file):**

1. As above, with `src/fix.ts` holding `class Square implements Shape {}` on line 2.
2. While window 2 is hidden, add four comment lines at the top.
3. Show window 2, put the cursor at line 2, press Ctrl+. and accept "Implement interface 'Shape'".

**Seen:** `size: number;` is written between the comment lines, not inside the class ([screenshot](evidence/lsp-stage-4-slice-1-verification/screenshots/04-parked-fix-applied.png)). The file is left unsaved.

**Steps (a second file):** open `util.ts` then `main.ts` in window 2, hide it, show it, then change `util.ts` outside Craidd. Window 1 reports the new error. Window 2 reports nothing ([screenshot](evidence/lsp-stage-4-slice-1-verification/screenshots/03-parked-hidden-tab.png)).

**Way out for a user:** close the file's tab and open it again (tested). Nothing tells the user to.

**Likely cause, read in the code and not traced on the wire:** hiding destroys the window's page but keeps its server, with its documents still open. When the new page opens a document again, `Documents::open` in `src-tauri/src/lsp/documents.rs` returns the existing entry and ignores the new text.

Scripts: `linked.test.mjs`, `parked-stale.test.mjs`. All failures were seen on two runs.

### F2. A `tsc` inside the solution is run

**Steps:**

1. Make a solution with an executable `tools/bin/tsc` that records each call.
2. Start Craidd with `<solution>/tools/bin` on `PATH`.
3. Open the solution and a `.ts` file.

**Seen:** the program is run as `tsc --version` by `craidd-studio`. The chip then says Craidd never runs a server that a project supplies ([screenshot](evidence/lsp-stage-4-slice-1-verification/screenshots/06-trust-solution-tsc.png)).

| Where the `tsc` is | Run? |
|---|---|
| `node_modules/.bin` on `PATH` | No |
| `tools/bin` on `PATH` | **Yes** |
| `node_modules/typescript/bin` on `PATH` | **Yes** |
| A folder outside, holding a symlink into the solution | **Yes** |
| Chosen with `set_tool_default` (the Preferences path) | **Yes**, when chosen. No server is started |

**Cause:** toolchain discovery runs `--version` on every candidate and skips only `node_modules/.bin` (`own_typescripts`, `discover` and `probe_usable` in `src-tauri/src/commands/toolchain.rs`). The check for "inside the solution" comes later, in the adapter.

**How likely:** it needs the solution's folder on the `PATH` Craidd was started with, for example by `direnv`. Opening a folder is then enough to run its code.

Script: `trust-npm.test.mjs`.

### F3. No `baseUrl` explanation before the project's TypeScript is installed (minor)

With `"typescript": "~5.8.3"` in `package.json` and no `node_modules`, the chip says "provisional, run npm install", and the error text says to remove `baseUrl`. Nothing says the build is unaffected ([screenshot](evidence/lsp-stage-4-slice-1-verification/screenshots/08-baseurl-not-installed.png)). The same happens in a project with no `typescript` package of its own. Whether the note appears after `npm install` without a restart was not checked.

Script: `tsconfig.test.mjs`.

### F4. A false error without a server: `/// <reference types="vite/client" />` (minor)

1. Start Craidd with no TypeScript 7.
2. Open `src/vite-env.d.ts` in Craidd's source.

**Seen:** `Cannot find type definition file for 'vite/client'. (2688)` ([screenshot](evidence/lsp-stage-4-slice-1-verification/screenshots/13-fallback-vite-env.png)). The other 22 files showed no error.

**Cause:** 2688 is not in `UNSEEN_MODULE_CODES` (`src/lib/lsp/monacoTypescript.ts`). Slice 1 adds this file to every new Tauri project.

Script: `fallback-vite-env.test.mjs`.

## Noticed, not judged

- The `baseUrl` explanation is only in the chip's hover text. The chip itself shows no warning sign.
- Without a server, Monaco's error underlines are not counted in Problems or in the status bar, which read zero ([screenshot](evidence/lsp-stage-4-slice-1-verification/screenshots/09-no-server.png)). `master` was not compared.
- Problems lists TypeScript hints (deprecated, unused) as rows, while the heading counts errors and warnings only.

The chip text in the screenshots is readable and, apart from F2, correct.

## Not tested

| Not tested | Why |
|---|---|
| A person using the IDE, a real desktop, narrow windows | Headless display at 1280×800 only |
| A release build or installed package, other distributions | Not in this job; the VMs were left alone |
| A shared or network folder changed by another machine | Needs a second machine |
| An inotify queue overflow in the IDE | Not forced; a Rust test covers recovery |
| Restart while file watching is limited (over 8,192 folders) | Not written |
| F1 in Rust, and F1 on `master` | Not run |
| A server quick fix that would edit another file | TypeScript 7.1.2 offered none to filter |
| A real `npm install` in the wizard project | Packages not all cached; no downloads allowed |

---

*Last updated: 23 December 2026 (Stage 4 slice 1 verification). Author: ShinkuKira21*
*This document is a record.*
