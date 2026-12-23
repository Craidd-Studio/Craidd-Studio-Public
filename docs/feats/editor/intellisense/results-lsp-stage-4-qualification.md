# Results: LSP Stage 4 — qualifying the TypeScript 7 language server

[Stage 4 design](design-lsp-stage-4-typescript.md) · [Scripts and logs](evidence/lsp-stage-4-qualification/)

**Outcome: TypeScript 7.1.2 passes as the server for January.** It failed nothing essential. The fallback, `typescript-language-server`, is not needed. Four things need work in Craidd, one of them a wizard template fix.

**What was run:** the real `tsc` 7.1.2 program on one Arch Linux host, 23 December 2026, through a small test client offering the same capabilities as Craidd's (`caps.rs`). **Craidd itself was not run,** so nothing here proves the feature inside the IDE. No product code was written.

**Downloads:** `typescript` 7.1.2 (35 MB installed) and the wizard project's packages (74 MB), into a scratch folder with install scripts off, as the operator approved. The global `tsc` is still 6.0.2.

---

## Craidd needs to handle these

1. **A new wizard project shows an error straight away.** TypeScript 6 and 7 both reject `import './style.css'` (TS2882); the project's own 5.8.3 accepts it. Adding `src/vite-env.d.ts` with `/// <reference types="vite/client" />` clears it, and 5.8.3 still passes.
2. **Craidd's shutdown message is refused.** Craidd sends `"params": null`; this server accepts only a message without `params`, and ignores `exit` sent with null. Craidd would wait out its 2-second exit limit and then kill the server. Leaving `params` out fixes it: the server then exits in about 1 ms.
3. **The settings request must be answered properly.** With empty answers, the server ran `npm install --ignore-scripts types-registry@latest`. With downloads switched off in the reply, it never called npm.
4. **`baseUrl` projects get false errors.** TypeScript 7 removed the option, so imports that rely on it fail with "Cannot find module".

## Speed and memory

Craidd's own source, type packages included, from memory-backed `/tmp`. Five new processes and 100 repeat requests for TypeScript 7; three processes for the baseline. Medians, with the range in brackets.

| | TypeScript 7.1.2 | `tsserver` 6.0.2 |
|---|---|---|
| First hover, from launch | **35 ms** (32–38) | 634 ms (616–638) |
| First diagnostics, from launch | **47 ms** (43–49) | 719 ms (713–726) |
| Memory after first results | **106 MB** (100–108) | 411 MB (396–415) |
| Repeat hover | 3.1 ms (0.3–5.1) | Not measured |
| Repeat definition | 0.1 ms (0.1–2.5) | 1 ms |
| Repeat completion after a dot | 0.3 ms (0.2–1.7) | 11 ms |
| Completion of any name, with imports | 4.1 ms (3.5–13.9), 1,181 items, 450 KB | Not measured |
| Edit, then new diagnostics | 12 ms (11–16) | Not measured |
| Memory after 100 requests | 159 MB | Not measured |
| All 170 source files open | 313 ms, 162 MB | Not measured |

These are server times, without Craidd's own handling and drawing. A first open from the slow project disk will take longer and was not measured.

**Soak:** 25,570 requests in 40 seconds of random, often broken, edits across 104 files gave no errors, crashes or timeouts. The slowest took 40 ms and memory stayed between 132 and 220 MB.

## What was checked

| Claim | Result | Script |
|---|---|---|
| Completion with details, hover, definition, signature help and diagnostics in `.ts`, `.js` and `.mts` | **Passed** | 01 |
| Hover, definition, signature help and diagnostics in `.tsx` and `.jsx` | **Passed**. Completion there was exercised only in the soak | 01, 16 |
| Completion in `.cjs` | **Passed**; its other features were not checked | 01 |
| Definition into TypeScript's own library, and into a package, opens a real file | **Passed** | 16 |
| Craidd's source: no false errors | **Passed**. The 6 errors reported come from `@xterm` packages missing from the main checkout's `node_modules`; `tsc` 6 reports the same 6 | 03, 14 |
| Wizard project on 5.8.3 | **Failed** on the stylesheet import (item 1); otherwise correct | 06 |
| 6.x and 7.x projects with current options | **Passed** | 04, 05 |
| Projects with removed options | **Mixed**, see below | 05 |
| JavaScript: `checkJs` on and off, `// @ts-check`, no config file | **Passed**. Type errors appear only when asked for; hover and completion work without a config | 04 |
| Project references: definition, references and rename across projects | **Passed** | 04, 13 |
| `rust-analyzer` beside TypeScript in the wizard project | **Passed**. While Rust loaded and compiled, TypeScript completion took 4.7 ms (at most 14.4 ms). Memory was 81 MB, against about 4.5 GB for `rust-analyzer` with its running compile | 06 |
| Killing `rust-analyzer` leaves TypeScript working | **Passed** | 06 |
| Two servers on one project, and a third on another | **Passed** as processes: an unsaved edit in one was invisible to the other, and killing one left both others working. 106 and 116 MB for the pair | 07 |
| Two real Craidd windows | **Not tested**; needs the adapter | — |
| Editor killed | **Passed**: the server exits by itself | 07 |
| Server missing, or TypeScript 6 | **Passed**: a clear start failure, or an immediate exit with "Unknown compiler option '--lsp'" | 07 |
| Server hangs | **Passed**: requests time out, and it resumes when unfrozen | 07 |
| Bad positions, unopened files, unknown methods, invalid JSON | **Passed**: the server stays up | 07 |
| A crash caused by the server itself | **Not tested**; none occurred. Kills stood in for it | 07, 16 |
| Writes no files and needs no network, with downloads off | **Passed**: nothing new in the project, home or temporary folders, and it works with the network removed | 09 |
| Other distributions, very large monorepos, long sessions | **Not tested** | — |

### Projects with removed options

5.8.3 accepts all of these. 6.0.2 calls them deprecated, and 7 reports an error on `tsconfig.json`.

| Option | In the editor |
|---|---|
| `target: es5`, `moduleResolution: node`, `module: amd`, `esModuleInterop: false`, `alwaysStrict: false`, `downlevelIteration` | One error on `tsconfig.json`. The test source file stayed correct |
| `baseUrl` alone | That error, **and false "Cannot find module" errors** in source files |
| `baseUrl` with `paths` | Errors on `tsconfig.json`; imports still resolved |

The error text says "Please remove it from your configuration", which is wrong advice for someone whose build uses 5.x. Craidd's version note has to explain it.

---

## Files changed outside the editor (S4-5)

Without being told, the server keeps showing old results. When told, it recovered every time without a restart:

| Change | Result |
|---|---|
| Created, changed or deleted source file; edited, new or deleted `tsconfig.json` | Correct on the next request |
| 1,000 / 10,000 / 50,000 changes in one message | Correct after 13 / 79 / 238 ms |
| `npm install` while running | Fixed by one event: `node_modules` created |
| A package updated in place | Fixed by `node_modules` **created**. Events for its lock file or "changed" did nothing |

A throwaway watcher (script 12), built on Linux's inotify, fed the real server:

| Event | Correct results after |
|---|---|
| `git switch` changing 2,000 files, and back | 0.69 s |
| Generator writing a new nested folder | 0.67 s |
| Another editor saving by rename | 0.67 s |
| Folder deleted | 0.67 s |
| `npm install` | 0.68 s |

About 0.65 s of each is deliberate waiting: 0.15 s in the watcher and about 0.5 s in the server.

| | Native watcher | Check on focus, plus Git |
|---|---|---|
| Git or a generator run in Craidd's own terminal | Seen | **Missed**: the window never loses focus |
| Another editor | Seen at once | Seen on return |
| Cost on Craidd's `src` | 28 folder watches | Under 1 ms |
| Cost on the whole repository | 13,071 folders, 11,988 of them in ignored `test-results`; 25 s to list on the first, cold run (not in the saved log), 0.05 s when warm | The same listing |
| Limits | This host allows 524,288 watches, with 124,836 in use | None |
| Shared or network folders | Usually sees no changes made by another machine (not tested) | Works |

**The watcher is the better primary, with the focus check as backup.** It must skip `node_modules` contents and build folders, run off the main thread, and have a folder limit. Not tested: event-queue overflow, and packages that generate code inside `node_modules` (such as Prisma), which it would miss.

## With no server: Monaco's own help (S4-6)

Monaco's worker (TypeScript 5.9.3) was run on 42 of Craidd's files that have **no** errors, with Monaco's current settings.

| Setup | Correct files shown with errors |
|---|---|
| **Today** | **37 of 42**, mostly "Cannot use JSX" (735) and "Cannot find module" (190) |
| JSX and module options set | 37 |
| Options set, and errors about unseen modules hidden | **5** |

The third setup still reported all six real errors planted in a test file. So type errors can stay: the noise comes from wrong settings and from modules Monaco cannot see.

## Rename and quick fixes (S4-7)

**Monaco's are unsafe, with or without a server:**

- **Rename** changes open files only, so an exported name breaks every file that isn't open. Even a local name is unsafe: renaming `size` in `return { size }` also renames the object's property, without a warning.
- **Quick fixes** read edits meant for any file but apply them all to the current one. "Declare property" on a class in `rb.ts` would write into `ra.ts` at `rb.ts`'s position. Fixes that touch only the current file are not affected.

**The server's are practical:**

| Check | Result |
|---|---|
| Rename reaches unopened files and unsaved text | **Passed** |
| Renaming `useSolution` across Craidd | **Passed**: 69 files, 347 edits, 2–37 ms. Applied to a copy, the type check was unchanged. Two smaller renames too |
| Shorthand and imported names keep their meaning | **Passed** (`dep as zz`, `dep: zz`) |
| Quick fixes and auto-import return complete edits, with no server command to run | **Passed** for the fixes tried |
| Renaming a built-in is refused | **Passed** |
| An invalid new name is refused | **Failed**: `not valid` and `class` were accepted. Craidd must check |
| Edits carry document versions | **Failed**: never, even when Craidd offers support. Craidd must check |
| Files outside any loaded project | **Failed**: a `tests/` file not covered by `tsconfig.json` was missed, and so was a second project without references until one of its files was opened |

---

*Last updated: 23 December 2026 (Stage 4 qualification, for lead review). Author: ShinkuKira21*
*This document is a record.*
