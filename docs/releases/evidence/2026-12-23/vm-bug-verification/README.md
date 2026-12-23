# VM bugs checked on the January 2027 candidate, 23 December 2026

**Roadmap track:** Wider Linux IDE release gate.
**Status:** FAIL. The recorded fixes in the candidate work, but one High save bug on shared folders remains. The new terminal defect found here (X1) is fixed in `b89ab48`. No release sign-off.
**Tested:** `d254801` for every row, except T1, T2 and X1, which were rerun on `b89ab48`. CJB job `aba925c8-b6da-4504-ad51-ff8eca7b43fd`.

`b89ab48` differs from `d254801` only in `src/lib/confirmAction.ts` and
`tests/ui/confirmations.test.mjs`, so the other rows still apply to it. Commits
after `b89ab48`, including the IBus fix merged in `15d5953`, were not checked.

**All results come from the Arch host. No VM was started or used.** FIXED means
fixed in the code and seen working here; it is not a retest on that distribution.

## Result

| Verdict | Count |
| --- | --- |
| FIXED | 12 |
| STILL PRESENT | 38 |
| REGRESSED | 0 |
| NOT VERIFIED | 24 |
| Total | 74 |

The same bug recorded by two lanes counts twice. X1 was new and is now fixed, so it is not in the count.

**Still present, by severity**

- **High:** U-F1, D-F2. U-F1 affects only the repository's own netcoredbg.
- **Medium:** U-F2, U-F5, U-F10, U-F14, D-F3, D-F11, F-F9, F-N1, M2, M3, M8, T5, T6
- **Low or info:** U-F3, U-F4, U-F6, U-F13, U-F19, U-F20, U-F22, D-F4, D-F5, D-F7, D-F8, D-F9, F-F1, F-F2, F-F4, F-F6, F-F7, F-F13, M1, M6, M9, M10, L4

Some of these are by design or decision: D-F7, F-F4, M8, M9 and M10.

## New defect, fixed in `b89ab48`

**X1. Escape on a terminal question also reached the shell.** Medium, a side
effect of `33e2bb1`, seen on `d254801`. Escape closed the question, focus
returned to the terminal, and the same key press then arrived there: `cat -v`
showed `^[`. The next character typed in Bash was lost, and Vim left insert mode
([screenshot](images/escape-leaves-vim-insert.png)). Seen with real X11 keys
and with WebDriver. Enter did not leak. Scripts: `leak.mjs`, `vim.mjs`.

| Check | `b89ab48` | `b89ab48` with the fix reversed |
| --- | --- | --- |
| `cat -v` after Escape, X11 keys and WebDriver | nothing arrives | `^[` arrives |
| Vim insert mode after Escape | kept | lost |
| `confirmations.test.mjs`, unmodified | passes | fails at "focus returned to a live shell" |

## Ubuntu 26.04

| ID | Bug | Severity | Fix | In candidate | Regression test | Check and evidence | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| U-F1 | Repository netcoredbg only works where it was built | High | `25af521`, on another branch | **no** | none | Ran a C# session with the shipped binary: `dlopen() error: /tmp/craidd-netcoredbg-release/…/libdbgshim.so`. `csdbg.mjs`, [screenshot](images/debugger-start-failure-shown.png) | **STILL PRESENT** |
| U-F2 | Unit tests need a Node with TypeScript stripping; not documented | Medium | none | — | none | Ran the suite with stripping turned off, as in Node 22: 15 files fail with `ERR_UNKNOWN_FILE_EXTENSION`. No `engines` field in `package.json` | **STILL PRESENT** |
| U-F3 | `cargo test --lib` needs `netcoredbg` on PATH | Low | none | — | the failing test itself | 371 pass, 1 fails: `ldi_pair_requires_selected_managed_debug_and_library_build_slots` | **STILL PRESENT** |
| U-F4 | `test:metrics` fails on a fresh machine | Low | none | — | none | Ran the same Cargo command with an empty `CARGO_HOME`: dependency resolution fails offline | **STILL PRESENT** |
| U-F5 | Wizard's "Tools for building" panel unreachable by keyboard | Medium | none | — | none | 30 Tab presses never enter it; 498 px shown of 584 px; nothing focusable inside. `wizard.mjs`, [screenshot](images/wizard-panel.png) | **STILL PRESENT** |
| U-F6 | Package metadata gaps | Low | none | — | none | Bundled `.deb`: long description `(none)`, maintainer without email, launcher name with a space, 256 px icon only at `@2`, build user's name in the binary | **STILL PRESENT** |
| U-F7 | Ubuntu renamed the WebDriver package | Info | none | — | none | Not a Craidd fault; only visible on Ubuntu | **NOT VERIFIED** |
| U-F8 | Cargo output on a VirtualBox share grows without limit | Info | none | — | none | Not a Craidd fault; needs a VirtualBox share | **NOT VERIFIED** |
| U-F9 | Ctrl+Q did not quit; light title bar | Info | none | — | `shortcuts.test.mjs` (key table only) | Ctrl+Q closed the window here, but the shortcut code has not changed since the lane's build, so the lane's result is unexplained. The title bar needs a desktop. `misc2.mjs` | **NOT VERIFIED** |
| U-F10 | `lldb-dap-20` and newer are not discovered | Medium | none | — | none | With only `lldb-dap-21` on PATH, Craidd reports the debugger missing, also after a rescan. `disc.mjs` | **STILL PRESENT** |
| U-F11 | `tauri dev` replaces the UI test binary | Low | none | — | none | Not run: `tauri dev` uses port 1420, which belongs to another project here | **NOT VERIFIED** |
| U-F12 | `timeout xvfb-run` hangs | Info | none | — | none | Tool behaviour, not Craidd; no Xvfb on this host | **NOT VERIFIED** |
| U-F13 | Writer-overflow LSP test is timing-sensitive | Low | none | — | the flaky test itself | Pinned to 2 CPUs on a busy host: 4 of 20 runs fail, the same rate as Ubuntu | **STILL PRESENT** |
| U-F14 | One-thread Step only with exactly LLDB 23.1.1 | Medium | none | — | unit test covers 23.1.1 only | LLDB 23.1.7, Rust worker paused, 3 threads: control absent, fallback text shown. `misc2.mjs` | **STILL PRESENT** |
| U-F15 | Debugger that fails to start says nothing | Medium | `6066577` | yes | `currentOutput.test.mjs` | Same failing netcoredbg: the candidate shows the `dlopen` error; with the fix reverted, only "dotnet debug session starting…". A second fake `lldb-dap` that dies at once is also reported. `csdbg.mjs`, `startfail.mjs` | **FIXED** |
| U-F16 | perf refused by Ubuntu's kernel setting; message does not name it | High (Ubuntu) | none | — | none | Needs `perf_event_paranoid` 4; this host has 2 and changing it was not approved. `perf_capture.rs` is unchanged since the lane's build | **NOT VERIFIED** |
| U-F17 | Metric chart brush selects page text | Medium (Ubuntu) | none | — | `metric-editor-quality.test.mjs` (opt-in) | Passes here, as it did on the host before, so it says nothing about Ubuntu's WebKitGTK 2.52.6 | **NOT VERIFIED** |
| U-F18 | Rust Native pairing does not reach window B | High (Ubuntu) | none | — | none | Never happened on this host. Needs Ubuntu's LLDB 21.1.8 | **NOT VERIFIED** |
| U-F19 | Several opt-in UI suites cannot pass | Info | none | — | the suites themselves | `metric-import`, `metric-ux` and `profiler-analysis` all fail here in the recorded way | **STILL PRESENT** |
| U-F20 | Wizard UI test is flaky | Low | none | — | the flaky test itself | 1 of 3 runs fails with "element not interactable" | **STILL PRESENT** |
| U-F21 | Lane set-up side effects | Info | none | — | none | About the VM set-up, not Craidd | **NOT VERIFIED** |
| U-F22 | Refused attach does not say why | Low | none | — | none | Attach to an ordinary `sleep` under `ptrace_scope` 1: Output says only "attach: request failed". `startfail.mjs` | **STILL PRESENT** |

## Debian 13

| ID | Bug | Severity | Fix | In candidate | Regression test | Check and evidence | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D-F1 | Packaged editor: no colours, stacked lines | High | `4908ecb` | yes | `contentSecurityPolicy.test.mjs`: fails when reverted | Embedded app, Rust, C# and C++ files: 8 colours, no collapsed or stacked lines, 0 policy violations. Reverted: 1 colour, stacked lines, 125 to 393 violations. `editor.mjs`, [candidate](images/editor-candidate.png), [reverted](images/editor-fix-reverted.png) | **FIXED** |
| D-F2 | False "Save failed" when a directory `fsync` returns `EINVAL` | High (shares) | none | — | none | A preloaded library made only directory `fsync` return `EINVAL`. Text **is** on disk, but Craidd alerts "Save failed: Error: Could not save main.rs." and the tab stays unsaved. Control without it: saves cleanly. Cause: `fs.rs:470`. `save.mjs` | **STILL PRESENT** |
| D-F3 | Outside edits to an open file never appear | Medium (shares) | `50f5003` (partial) | yes | `externalReload`, `editorModelSync`: fail when reverted (partial revert, see Gaps) | Improved: a clean tab reloads when the window gets focus. As reported (window keeps focus for 20 s): still nothing. `misc.mjs`. Local disk, not a share | **STILL PRESENT** |
| D-F4 | Tool banner order changes between launches | Low | none | — | none | No tools on PATH, five windows: five different orders; "Inspect tools" opens the first. `wizard.mjs` | **STILL PRESENT** |
| D-F5 | Internal IDs in messages | Low | `a481e0f` (partial) | yes | debugger message only | The "csharp tools" text is gone. "No language_server tool found for rust" is still built at `toolchain.rs:374`, and passing tests expect it. The tooltip was not opened | **STILL PRESENT** |
| D-F6 | Xfce labels the group "Craidd-studio" | Low | none | — | none | The window class is still `Craidd-studio`, the recorded cause, but the label itself needs Xfce. `cls.mjs` | **NOT VERIFIED** |
| D-F7 | User data stays after removal | Low | none | — | none | Data still goes to `~/.craidd-studio`. Normal for packages; removal itself was not run | **STILL PRESENT** |
| D-F8 | Package metadata: no description, AppStream or licence | Low | none | — | none | Same bundle as U-F6: no AppStream file or licence, build paths in the binary | **STILL PRESENT** |
| D-F9 | "Debugger not detected" stays after a valid path is chosen | Low | none | — | none | 8 s after setting the path the check says found, but the banner is still there. `startfail.mjs` | **STILL PRESENT** |
| D-F10 | rust-analyzer reinstalls `rust-src` | Info | none | — | none | Not Craidd's doing; needs rustup, which this host lacks | **NOT VERIFIED** |
| D-F11 | A/B probe reads a half-written file | Medium (experiment) | none | — | none | The probe's own `count()` raised the recorded `invalid literal … ''` while a thread rewrote the file. This shows the race, not how often it happens | **STILL PRESENT** |

## Fedora 45

| ID | Bug | Severity | Fix | In candidate | Regression test | Check and evidence | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F-F1 | .rpm has the default launcher | Low | none | — | none | Bundled `.rpm`: only `Craidd Studio.desktop`, `Categories=` empty | **STILL PRESENT** |
| F-F2 | Package metadata: licence, AppStream, signing | Low | none | — | none | Same `.rpm`: no AppStream file, group "Unspecified", build paths in the binary | **STILL PRESENT** |
| F-F3 | "rescan csharp tools" in the F5 message | Low | `a481e0f` | yes | `missing_debugger_messages_mention_choosing_a_path`: fails when reverted | New text confirmed by the test and in the app's banner source | **FIXED** |
| F-F4 | User data stays after removal | Low | none | — | none | Same as D-F7 | **STILL PRESENT** |
| F-F5 | Packaged editor styling | High | `4908ecb` | yes | as D-F1 | Same as D-F1 | **FIXED** |
| F-F6 | Stale debugger banner | Low | none | — | none | Same as D-F9 | **STILL PRESENT** |
| F-F7 | Debugger line shows no version | Low | none | — | none | Craidd still stores `lldb-dap: LLVM (http://llvm.org/):` as the version. `misc2.mjs` | **STILL PRESENT** |
| F-F8 | `rust-src` reinstalled | Info | none | — | none | Same as D-F10 | **NOT VERIFIED** |
| F-F9 | A/B probe race | Medium (experiment) | none | — | none | Same as D-F11 | **STILL PRESENT** |
| F-F10 | Linked Debug ends a native program after 30 to 45 s | High | `8ffdc75` | yes | `native_sessions_with_real_lldb` (run by hand): fails when reverted | Real `lldb-dap`: launch and attach stay up past 65 s, and a program that never starts still times out at 30 s. In the app, two linked Rust programs ran 52 s under Linked Debug. `loop.mjs`. Not run with the Tauri client | **FIXED** |
| F-F11 | Output lost when a debug session ends | Medium | `6066577` | yes | `currentOutput.test.mjs`: 8 of 8 fail when reverted | Log kept after exit and after Stop. Reverted: only "cargo debug session starting…". `c11-isolation.mjs` | **FIXED** |
| F-F12 | `threads: notStopped` repeats | Low | `6066577` | yes | `only_the_expected_threads_refusal_stays_out_of_output`: fails when reverted | 0 such lines in both windows after 52 s. `loop.mjs` | **FIXED** |
| F-F13 | Start capture hidden on a short screen | Low | none | — | none | At 1280×696 the area is 119 px high with 341 px of content; Start capture is out of view. `perf.mjs`, [screenshot](images/start-capture-hidden.png) | **STILL PRESENT** |
| F-F14 | Duplicate Window hidden once | Low | none | — | `duplicateWindowPolicy.test.mjs` | The window was visible in every run here. Probably the documented window limit, which counts every open Craidd window; not reproduced | **NOT VERIFIED** |
| F-N1 | One-thread Step version check | Medium | none | — | as U-F14 | Same as U-F14 | **STILL PRESENT** |
| F-N2 | A worker with no source line cannot be stepped | Info | none | — | none | Expected behaviour; needs C# debugging | **NOT VERIFIED** |
| F-N3 | C# step cut short by another worker | Info | none | — | none | Needs a working netcoredbg | **NOT VERIFIED** |
| F-N4 | Gold Stop ignored while the C# app has focus | Unknown | none | — | none | Seen once in the lane; needs a working netcoredbg and a desktop | **NOT VERIFIED** |
| F-N5 | LDI window B does not come to the front | Info | none | — | none | Allowed by the checklist; needs LDI with netcoredbg | **NOT VERIFIED** |
| F-N6 | Open Recent replaced the open solution | Unknown | none | — | none | With one window the solution stayed open. The lane had linked windows, which was not repeated. `misc2.mjs` | **NOT VERIFIED** |
| F-N7 | Jumbled C++ output | Info | none | — | none | Comes from the test program, not Craidd | **NOT VERIFIED** |

## Linux Mint 22.3

| ID | Bug | Severity | Fix | In candidate | Regression test | Check and evidence | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M1 | Package metadata | Low | none | — | none | Same as U-F6 | **STILL PRESENT** |
| M2 | Wizard panel by keyboard | Medium | none | — | none | Same as U-F5 | **STILL PRESENT** |
| M3 | No keyboard way to open a file | Medium | none | — | none | Ctrl+P opens nothing; the shortcut table has no such command | **STILL PRESENT** |
| M4 | EGL/Zink warnings | Info | none | — | none | Comes from a VM without 3D | **NOT VERIFIED** |
| M5 | Light title bar | Info | none | — | none | Drawn by the desktop; needs Cinnamon | **NOT VERIFIED** |
| M6 | LSP tests time out under load | Low | none | — | as U-F13 | Same as U-F13. The second test, `every_terminal_cause_leaves_the_same_invariants`, did not fail here | **STILL PRESENT** |
| M7 | First Rust debug start ended with no reason | Medium | none | — | none | Not seen in any first start here, but it was seen only once. If it returns, the reason should now be visible (U-F15) | **NOT VERIFIED** |
| M8 | netcoredbg outside PATH is not found | Medium | `a481e0f` (advice only) | yes | message test only | `~/.local/opt/netcoredbg` still not found. This was a decision; the message now says how to choose a path. `disc.mjs` | **STILL PRESENT** |
| M9 | File Discovery does not refresh by itself | Low | none | — | none | New file not listed after 20 s. By design. `misc.mjs` | **STILL PRESENT** |
| M10 | `~/.craidd-studio` stays after purge | Low | none | — | none | Same as D-F7 | **STILL PRESENT** |

## Terminal on Mint

| ID | Bug | Severity | Fix | In candidate | Regression test | Check and evidence | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | Terminal confirmations never appear | High | `33e2bb1` | yes | `confirmAction.test.mjs`: fails when reverted | On `b89ab48`: `confirmations.test.mjs` passes unmodified. On `d254801`: passes with two waits adapted (`conf2.mjs`), and fails at "paste asks" when `33e2bb1` is reverted | **FIXED** |
| T2 | Solution Explorer acts on the wrong project | High | `cae342f` | yes | `projects_get_distinct_ids_whatever_their_names`: fails when reverted | Same UI runs, on both hashes: Delete and the terminal hit C++ and C# correctly | **FIXED** |
| T3 | IBus repeats £ and € | High | `6105226`, on another branch | **no** | none | The candidate does not have the fix. Private IBus, US engine, remapped £ key: `££x££` arrived correctly, so the bug did not appear here and this proves nothing about Mint. `term2.mjs` | **NOT VERIFIED** |
| T4 | 24-bit colours lost | Medium | `4908ecb` | yes | as D-F1 | `#ff8000` shows as `rgb(255, 128, 0)`, 0 violations. Reverted: default colour. `term.mjs` | **FIXED** |
| T5 | Ctrl+Shift+V opens a box | Medium | none | — | none | Still opens "Paste terminal input" (WebDriver keys). `term.mjs` | **STILL PRESENT** |
| T6 | Middle click pastes the clipboard | Medium | none | — | none | Real X11 click: pasted `clipTEXT`, not the selected `primTEXT`. `term2.mjs` | **STILL PRESENT** |

## Linked windows and editor (`docs/bugs/29-11-2026`)

| ID | Bug | Severity | Fix | In candidate | Regression test | Check and evidence | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L1 | Breakpoint in one linked window stops the other | High | `a06c862`, `9041773`, `d632685` | yes | `breakpointScope.test.mjs`: 7 fail when reverted; `linked_isolation_dap`: 5 of 6 fail | 6 of 6 pass with real `lldb-dap`. In the app, CS1 paused at `main.rs:2` and CS2 ran to the end. `c11-isolation.mjs` | **FIXED** |
| L2 | Profiler shows another window's profile | Medium | `810d7ef` | yes | `profiling.test.mjs`: fails when reverted | Two real processes keep separate histories. The Profiler panels were not compared in the app | **FIXED** |
| L3 | Gold markers are shared by the whole solution | Medium | none | — | none | Recorded as an open decision; `gold.rs` is unchanged. Read, not run | **NOT VERIFIED** |
| L4 | Rust `//` straight after `;` is not coloured | Low | none | — | none | Comment after `;` has the plain text colour; with a space it is green. `comment.mjs` | **STILL PRESENT** |

## How it was checked

- **Build:** `git archive d254801` into memory-backed `/tmp`, `npm ci --prefer-offline`, then `tauri build --debug --no-bundle`. App SHA-256 `2b58c642…a8d9`. The `b89ab48` app was built the same way (`c30efe7b…f2ce`); reversing its one source change gave back `2b58c642…a8d9` exactly.
- **Host:** Arch, WebKitGTK 2.54.5, LLDB 23.1.7, Node 24.21, .NET SDK 11.0.101, no netcoredbg.
- **Display:** the repository's UI harness on a private Xwayland inside headless weston, never the live desktop.
- **Baseline:** Node 306 of 306 pass, on both hashes. Rust was run on `d254801` only. There, 371 pass, 1 fails (U-F3), 22 ignored.
- **Reverting fixes:** each fix was reversed in a scratch copy and its test run. A second app with `4908ecb`, `6066577` (interface part), `33e2bb1` and `cae342f` reversed (`d05c08d3…4f9b`) ran the same UI scripts. In Rust, some fixes were undone by a one-line edit (`rust.sh`).
- **Packages:** `.deb` and `.rpm` were bundled from a debug build and unpacked, not installed. Their contents are valid evidence; their size is not.

The scripts are in [scripts/](scripts/). They are test tooling and expect the
scratch folder named in `ui.sh`. `flib.mjs` and `c11-isolation.mjs` come from
the Ubuntu lane.

```bash
node --test tests/*.test.mjs
cargo test --lib
cargo test --lib linked_ -- --ignored --test-threads=1
cargo test --lib native_sessions_with_real_lldb -- --ignored --nocapture
```

**Runs thrown away.** The first linked-debugger run failed because my
environment had turned off debug information. The first save run typed into the
"Go to line" box. The first IBus run may not have reached IBus. All were
corrected and repeated.

## Gaps

- **Nothing was retested on a VM.** D-F2 and D-F3 need a VirtualBox share; T3 needs Mint; U-F16, U-F17 and U-F18 need Ubuntu.
- **No working C# debugger here**, so C# stepping, LDI and the Build Order Lab were not run. For U-F1 and U-F15 the scratch copy of the C# lab was moved to .NET 11.
- **F-F10's test does not run by default.** It takes about 3 minutes and is marked `ignored`.
- **`003fa35` (editor markers) is only half guarded.** Removing its call from `EditorPane.tsx` leaves `releaseModel.test.mjs` passing. It is not a VM bug.
- **`50f5003` did not reverse cleanly**, because later work changed the same lines. Its tests failed on the partial revert, which is weaker evidence.

---

*Last updated: Phase 3.y, 23 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
