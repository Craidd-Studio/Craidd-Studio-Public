# Results: LSP Stage 4, slice 1 — TypeScript and JavaScript in the IDE

[Design](design-lsp-stage-4-typescript.md) · [Server qualification](results-lsp-stage-4-qualification.md) · [UI harness](../../../../tests/ui/README.md)

**Status:** **Accepted by the lead at `7d950c5`.** Its first independent verification found four faults (F1 to F4), and [all four are fixed](#fixes-after-verification). The second round still reads FAIL, only because of an older Rust route (`cargo metadata` and rust-analyzer's `rustc`) that has its own job. Completion, hover, diagnostics, signature help and go-to-definition work in the real IDE for `.ts`, `.tsx`, `.js` and `.jsx`, on a small project, a wizard Tauri project and Craidd's own source. Server-backed rename (S4-7c) is [slice 2](results-lsp-stage-4-slice-2.md).

**Tested:** 23 December 2026, Arch Linux, TypeScript 7.1.2, the embedded debug build (no development server), on a private headless display. Nothing here was checked by a person using the IDE.

---

## What a user gets

- The five features and quick fixes from one TypeScript 7 server per project and window, for all eight extensions.
- Without a usable server, the chip says why and "limited to open files", and Monaco answers from open files.
- Files changed by Git, a generator or another program are noticed while Craidd keeps focus.
- Monaco's rename is gone everywhere (S4-7a). Quick fixes that would edit another file are not offered (S4-7b).
- New Tauri projects include `src/vite-env.d.ts` (S4-10).

## Fixes after verification

The verification record is on the branch `verify/typescript-slice-1` (`448acfa`). Each new UI scenario was run on the old app and failed there, then on the fixed app and passed.

| # | Fault | Now |
|---|---|---|
| F1 | After hiding and showing a window, the server kept the old text. A quick fix could write into the wrong lines | The shown window starts afresh. The server closes every document the old page had, reads the disk, and gets the new page's text when a file opens |
| F2 | Discovery ran a `tsc` from inside the solution to learn its version | Nothing inside a solution open in any window is run by discovery, and no language server is started from there |
| F3 | `baseUrl` was not explained before the project's TypeScript was installed | Explained from the range in `package.json`. With no clear range, nothing is claimed about the build. It updates after an install without a restart |
| F4 | A false error 2688 for `vite/client` without a server | Hidden without a server. A server's own 2688 still shows |

**F1 was in all three languages.** Rust, C++ and TypeScript each failed on the old app and pass now. The faulty file is the same on `master`, so Rust and C++ very likely have this fault there too. It was not run on `master`.

**Unsaved text is safe in F1.** Craidd refuses to hide a window that has unsaved files, so a document the shown window has not opened yet always matches the disk.

**What F2 changes for tools inside an open solution:**

| Tool | Behaviour |
|---|---|
| Language servers: `tsc`, and now also rust-analyzer and clangd | Skipped. The next one on `PATH` outside the solution is used. Choosing one in Preferences is refused with the reason |
| Other tools, such as `node` or `cmake` | Still listed and still used by builds you start. Their version reads "not checked" |
| A `tsc` build step | Unchanged |

This also applies when a home folder is opened as a solution: a rust-analyzer in `~/.cargo/bin` is then inside it and refused.

**The verifier's own scripts,** run unchanged on the fixed app, all pass: `parked-stale` 3, `linked` 8, `trust-npm` 6, `tsconfig` 7. `fallback-vite-env` now reports no error. The hide-and-show scenarios passed in three runs of three.

## Real IDE results

Run by `tests/ui/lsp-typescript.test.mjs`. Every scenario passed on the final build, except the parts under [Not done](#not-done).

| # | Checked | Result |
|---|---|---|
| V-T1 | The five features in each of the four file types; each result once | Pass |
| V-T1 | Craidd's own source and a wizard Tauri project, each with rust-analyzer beside the TypeScript server | Pass. No false errors in the file opened (`src/App.tsx`, `src/main.tsx`) |
| V-T2 | Two windows on one solution: one server each, unsaved edits stay in their window, closing one ends its server and leaves the other working | Pass |
| V-T3 | Monaco's TypeScript worker does not start beside a server. After a crash Monaco takes over; after ↻ Restart only the server's markers remain | Pass, after one fix (below) |
| V-T4 | `git switch` typed in Craidd's own terminal | Pass, new error shown after 0.8 s |
| V-T4 | More than 8,192 folders: the chip says watching is limited, and a check on focus finds the change | Pass, 9 of 9 |
| V-T5 | Rust and C++: all five features, then both servers stop | Pass, both gone 0.46 s after closing (one run) |
| V-T6 | First open of Craidd's frontend from a spinning disk with its files dropped from memory | Pass, 0.7–1.0 s slower than warm |
| — | Quick fix, auto-import, each undone in one step; missing packages provisional until installed | Pass |
| — | TypeScript 6.0.2 is refused with instructions; the Rename command is absent | Pass |

**Time from clicking the file, and server memory:**

| Project | Chip ready | Diagnostics known | Server memory |
|---|---|---|---|
| Craidd's source, in memory | 2.3 s | 2.4 s | 104 MB |
| Wizard Tauri project, in memory | 2.2 s | 2.2 s | 60 MB |
| Craidd's frontend, spinning disk, cold (3 runs) | 2.2–2.3 s | 3.0–3.3 s | 118–124 MB |
| The same, warm (3 runs) | 2.2–2.3 s | 2.3 s | 104–108 MB |

About 0.8 s of each figure is the test opening the file, and up to 1.5 s is Craidd's existing wait before it starts any server. The server itself is ready in about 10 ms.

## Automated suites

| Suite | `master` | Slice 1 |
|---|---|---|
| Node | 310 pass, 0 fail | 324 pass, 0 fail |
| Type check | Clean | Clean |
| Rust library | 373 pass, 1 fail | 407 pass, 1 fail |
| Real rust-analyzer and clangd (opt-in) | 6 of 6 | 6 of 6, plus 1 new for TypeScript |

**The Rust failure is not new:**

- `ldi_pair_requires_selected_managed_debug_and_library_build_slots` fails on `master` too: this machine has no `netcoredbg`.
- Two older tests depend on timing and passed in this run, but can fail in others. Repeated under heavy load, `f2_refresh…` failed 3 of 120 times on `master` and 2 of 120 here. `a_forced_writer_overflow…` failed 62 of 200 on `master` and 72 of 200 here.

**What rust-analyzer and clangd receive:** the settings replies are unchanged. One frozen test passes on both `master` and this branch. The capabilities Craidd declares to them are unchanged too. The only intended difference is that `shutdown` and `exit` no longer carry `params: null`.

## Found and fixed while testing

- **Monaco's worker started beside the server** when you jumped to a file and left before it had attached. At the time, only a file open solely in the side editor counted as having no server; see [Known limits](#known-limits).
- **An install could be reported twice** by the watcher. A watcher test had failed once without a captured reason. This is the likely cause, and it has not failed since.

## Not done

- **A shared or network folder** changed by another machine (V-T4). Linux does not report those changes, and the VMs were left alone. ↻ Restart is the remedy.
- **An event-queue overflow in the IDE** (V-T4). Recovery is covered only by a Rust test.
- **`CRAIDD_LSP=0` and a file in no project** in the real IDE. Their rules are covered only by Node tests.
- **Rust and C++ stop times against `master` in the IDE.** They were compared only outside it, where the opt-in tests took 15.3 s against 15.2 s.

## Known limits

- An open tab keeps its text when its file changes on disk, until Craidd's window next gets the focus. The server follows the tab. This is how every window already worked.
- ~~A file opened only in the side editor never gets a server, in any language. TypeScript files there use Monaco.~~ Fixed on 24 December 2026: it gets its server as in the main editor, so its errors are in Problems and the status bar. When the side view closes, a file that was never in the main view leaves its server, unless it has unsaved changes.
- Code generated inside `node_modules`, for example by Prisma, can still need ↻ Restart.
- If a file changes between offering a quick fix and choosing it, Monaco refuses the fix.

## Size

About 1,300 lines of product code and 1,300 of tests, against an estimate of about 2,500. The verification fixes add about 210 and 350.

## Run it again

```sh
npm run test:ui:build
CRAIDD_TEST_TS7=/folder/with/tsc7 node --test --test-concurrency=1 tests/ui/lsp-typescript.test.mjs
```

The test file's first lines list the optional settings for a real project and for the too-old check.

---

*Last updated: 24 December 2026 (Stage 4 slice 1, accepted). Author: ShinkuKira21*
*This document is a record.*
