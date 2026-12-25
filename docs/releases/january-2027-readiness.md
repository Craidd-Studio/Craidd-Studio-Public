# January 2027 public release: readiness

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Record, updated 25 December 2026. **Not ready for public release.** Finished work is consolidated on local `master`; three release blockers are open.

[Release index](README.md) · [Shipping policy](policy-shipping.md) ·
[Quality gates](../uiux/public-release-quality-gates.md) ·
[Roadmap](../roadmaps/Roadmap-v0.0.4A.md)

## Verdict

Local `master` is in better shape than before and shows no regression in the
checks below. It isn't a release candidate yet, because:

| Blocker | Why it blocks | Job |
| --- | --- | --- |
| Human acceptance | Everything here was run by scripts. No person has accepted this build, and Stage 1 IntelliSense gate G1 is a recorded Fail awaiting a rerun | `1fa256d1` |
| Install and upgrade tests | The second candidate (`13def46`) installed, upgraded, downgraded and was removed on Mint 22.3, Fedora 45 and Debian 13, and new C++, Rust and Tauri projects worked where tried. It **failed** on one fault: LLDB 18 and 19 ignored the environment of a debugged program. Fixed: the third candidate (`c4ca43f`) passed that check on Mint 22.3 and Debian 13. A new user's first steps on it then showed that closing a window, logging out or renaming a folder could lose unsaved work, and that breakpoints never stopped in a CMake project with a profile. These are fixed; the fourth candidate must be tested in full. Ubuntu not run. C# debugging not tested: no `netcoredbg` | `9569c896` |
| Frozen release build | Four candidates were built in the clean Mint VM and rejected; a fifth comes next. The published files need a build from the tag | `5720d736` |

The false "Save failed" on VirtualBox shared folders is
[fixed](#fixed-after-this-report) and passes on a real share in Linux Mint.

The TypeScript blocker of 23 December is closed: see
[since this report](#since-this-report). Debugging Node programs and a
Tauri app's window is also in local `master`, and passed its independent test.

The three-language Alpha goal also needs C#, where no server has been chosen
(`14ddabbd`). The roadmap gate accepts C++ in its place.

## Master before and after

| Reference | Before | After |
| --- | --- | --- |
| Local `master` | `cae342f` | `15d5953` on 23 December; `7d2ef41` on 24 December, plus this update |
| `origin/master` (staging) | `4072c16` | Unchanged; nothing pushed |
| `public/master` | `18af390` | Unchanged; nothing pushed |

Local `master` moved by fast-forward. Pushing it needs the operator's approval.

## What was merged

| Branch | Tip | What it adds |
| --- | --- | --- |
| `claude/merge-fix-branches-393a9b` | `cc2cdf0` | Styled editor in packages, native debugger readiness, Output kept after a session, clearer debugger-path messages, breakpoints and profiling kept to their own linked session |
| `fix/lsp-stage-2-ide-issues` | `1feb3f9` | C/C++ IntelliSense through clangd, signature help (Rust too), safer save conflicts, reload of files changed outside the IDE, no lost typing during a save |
| `verify/lsp-stage-2-results`, `verify/lsp-stage-2-probes`, `verify/lsp-lifecycle-results`, `docs/lsp-alpha-three-languages`, `claude/bug-one-thread-step-lldb-version`, `claude/bug-rust-comment-colour`, `verify/terminal-mint-x11` | | Records only |
| `fix/terminal-ibus-input` | `6105226` | Symbols typed through IBus reach the terminal once; Enter after AltGr is kept |
| `claude/release-vm-verification-9def23` | `e73ad30` | The [VM bug check](evidence/2026-12-23/vm-bug-verification/README.md) |
| `claude/release-shipping-policy-b4f527` | `9744d7d` | The draft [shipping policy](policy-shipping.md) |

The integrated terminal and Rust IntelliSense Stage 1 were already in master.

Two bugs were found while checking the combined code, and fixed:

- `003fa35`: a closed, renamed or Saved As file kept its old error markers.
  Neither branch had this alone; it came from combining them.
- `b89ab48`: pressing Escape in a terminal question also typed Escape into
  the shell, so Bash lost the next letter. This was already in master.

**For the operator to know:** a directive of 1 December 2026 kept the fix
branches apart until review, ahead of a consolidation step. This assignment
was taken to be that step. The IntelliSense
[decision register](../feats/editor/intellisense/decisions-lsp-alpha-grouped.md)
is still unreviewed, including signature help now being on for Rust (C-12).

## Checks

All on the Arch host (`sk27`), 23 December 2026. Desktop checks used private
displays, not the live desktop. Results are script-observed and wait for a
person's review.

| Check | Code | Result |
| --- | --- | --- |
| TypeScript check, frontend build | `15d5953` | Pass |
| Node tests | `15d5953` | 310 of 310 |
| Rust library tests | `b9a0b58` (same Rust code) | 371 pass, 1 fail: `ldi_pair_requires_selected_managed_debug_and_library_build_slots` needs `netcoredbg`, which this host lacks |
| Rust integration, real clangd | `b9a0b58` | 7 of 7, 1 of 1 |
| Desktop: terminal, confirmations, exit, titles, menus, profiler workspace, project wizard | `15d5953` | 10 of 10. The wizard test failed once on an earlier build by clicking too early, and has passed every run since |
| Desktop: metric editor, metric source change | `15d5953` | 2 of 2 |
| Desktop: metric import, metric UX, profiler analysis, symbol locations | `b89ab48` and old master | **Fail on both**, at the same point: outdated tests, not a regression (`a4185232`) |
| clangd in the IDE: features, provisional errors, database, build folder and configuration changes (N1, N2, N5, N6, N9, N10) | `b9a0b58` | Pass |
| Error markers after Save As and rename (N3, N8), Rust and C++ | `003fa35` | Pass |
| Saving: Ctrl+S, 30 keys typed during saves, outside changes, Save As | `b9a0b58` | Pass, nothing lost |
| Linked windows: servers stop with their own window | `b9a0b58` | 3 of 3 |

The embedded debug build of `15d5953` has SHA-256 `862fab78…1104ed1a7`.
The IBus fix was tested with real IBus keys on Mint by the session that wrote
it. Here only its unit tests and the ordinary terminal suite ran.

**Not run in this table:** C# debugging in the IDE (no `netcoredbg`), any VM, any package of
this code, Unity, performance targets and the live desktop.

One Rust test, `a_forced_writer_overflow_desyncs_then_resyncs_to_the_model_text_exactly_once`,
failed once under load and then passed 16 of 16 (`d2cb1a0a`).

## Reported VM bugs

**Verdict: FAIL.** An independent session checked all 74 reported entries on
`d254801`, from the Arch host. No VM was used, so "fixed" means fixed in the
code and seen working on the host, not retested on that distribution. See the
[full record](evidence/2026-12-23/vm-bug-verification/README.md).

| Verdict | Count |
| --- | --- |
| Fixed | 12 |
| Still present | 38, of which 5 are by design or decision |
| Not verified | 24, most needing a VM, a C# debugger or a real desktop |
| Regressed | 0 |

- **Fixed:** the unstyled packaged editor, lost Output, silent debugger
  failures, native sessions ending after 30 to 45 seconds, breakpoints leaking
  between linked windows, the missing terminal questions, wrong-project
  actions and 24-bit terminal colours.
- **Still present, High:** the repository's own C# debugger, which works only
  where it was built (`573368b6`). The false "Save failed" was also present
  then and has been [fixed since](#fixed-after-this-report).
- **Changed since `d254801`:** the new Escape defect (X1) is fixed by
  `b89ab48`. The IBus fix (T3) is merged, and its test passes on
  `cbd41b2` in Mint.

### Fixed after this report

**False "Save failed" (`1d32acc9`, Debian F2).** Craidd writes the text, moves
it into place, then asks the folder to sync. VirtualBox shares refuse that last
step (`EINVAL`), and Craidd reported a failed save. A folder that can't be
synced no longer counts as a failure. Real errors, such as a disk fault or a
failed write, are still reported.

Checked on the Arch host with the fault simulated: the old code alerts and
leaves the tab unsaved, and the fixed code saves cleanly. The new Rust test
fails without the fix. Rust library tests: 373 pass, and the same one needs
`netcoredbg`.

The Linux Mint lane then tested commit `cbd41b2` on a real VirtualBox share:
**PASS**. The old build shows the false alert there and the fixed one doesn't,
and a read-only folder still gives an error. See the
[Mint record](evidence/2026-12-23/save-fix-mint/README.md).

## Since this report

Merged into local `master` on 24 December 2026, each after lead review:

| Commit | What it adds |
| --- | --- |
| `016b7d9` | TypeScript and JavaScript IntelliSense and project-wide rename, using the user's own TypeScript 7. An independent session failed it once, then passed the fixes ([results](../feats/editor/intellisense/results-lsp-stage-4-slice-1.md)). Also the terminal fixes, a kept UTF-8 byte-order mark and repaired metric tests |
| `2f9cebd` | A file open only in the side view gets its language server |
| `b600e5f` | The editor no longer misses the signal to resend text to a busy language server; two unreliable tests repaired |
| `9912884` | The terminal clipboard test works where `/bin/sh` is dash, and proves the click arrives |
| `7d2ef41` | The [Linux Mint record](evidence/2026-12-24/terminal-fixes-mint/README.md) |

| Check | Code | Result |
| --- | --- | --- |
| TypeScript check, Node tests | `b600e5f` | Pass, 345 of 345 |
| Rust library tests | `b600e5f` | 414 pass; the same one needs `netcoredbg` |
| Desktop: language servers | `b600e5f` | All pass; two tests that need a chosen real project were skipped here; the developer's session ran them on `9116fe9` |
| Desktop: files in the side view | `b600e5f` | 6 of 6 |
| Desktop: metric import, metric UX, metric defects | `2f9cebd` | Pass. Metric UX fails on an X11 private desktop at a narrow width and passes on Wayland; the cause is not known |
| Linux Mint: terminal, installed `.deb`, saving on a share, TypeScript | `2f9cebd` | Pass |

**Later on 24 December, also merged:**

| Commit | What it adds |
| --- | --- |
| `1c7c98d` | The Rust tool security fix below |
| `942ad99` | F2 just after opening a file waits for its server; a timing-dependent test repaired (`e6333b8`) |
| `af96b85` | After an edit, Problems rechecks open files behind other tabs |
| `fdd13f6` | Old-style mouse clicks reach terminal programs |
| `f85a30d` | Debugging Node programs, and a Tauri app's window beside its Rust |
| `4512e03` | After a Git switch or an outside edit, Problems rechecks open files behind other tabs, at most 12 at a time. `rust-analyzer` does more work while you edit |
| `4a753ff` | Licence, notices and package details, and one command that assembles release files |
| `3d9f904` | Release files no longer contain the builder's folders |
| `336a912` | Rust and C++ debugging waits for an LLDB that starts slowly |
| `e61bb0d` | Any `lldb-dap-N` is found, with its version; the missing-debugger notice stays true. Not yet tried on Ubuntu (`6abb0518`) |
| `e611498` | Edits by other programs show in open files while the window keeps focus (`59642eb4`) |
| `d931ffd` | Files open from the keyboard; the wizard's details scroll by keyboard; Start capture stays in view (`78fcd3a9`) |
| `e4bac77` | A refused attach says why, tools are named in words, Rust comments are coloured (`510f1af3`); an unsafe `exports.name` rename is refused (`ba0fc8d5`) |
| `196cd7e` | App ID `com.skira21.craidd-studio`; the GitHub issues page is the contact |
| `d4703f8` | All licence texts, artwork records, and pinned release tools (`919a77f0`, `697ce4d7`) |
| `33babef` | New C++ and C# projects build and run; the rpm leaves no empty folder. Found by testing the first candidate |
| `e371d7e`, `cfd3eae` | Install test script; release notes draft for 0.1.0 |
| `458dc52` | LLDB 18 and 19 get a debugged program's environment. Found by testing the second candidate |
| `a6a833b` | Closing a window asks about unsaved files, and so does the desktop's log-out dialog; a renamed folder keeps its open files; a read-only file is not replaced; breakpoints stop in a CMake project with a profile; Debug takes a Rust program argument and names a profile it does not use. Found by testing the third candidate |
| `50a4e7c` | The log-out dialog names Craidd; Close in the window list asks about another window's unsaved files; the Exit question counts files afresh. Found by testing the fourth candidate (`ec19ec6`), which passed the other new checks on Mint |

**Debugging Node and Tauri windows.** The independent tester failed it twice:
a release build started by a command opened the debug port, and with two paused
windows one could be left stuck. Both are fixed, and the
[last recheck](../feats/debugging/evidence/2026-12-24-final/README.md) passes
at `82f37f2`, the same code as `f85a30d`.

| Check | Code | Result |
| --- | --- | --- |
| TypeScript check, Node tests | `82f37f2` | Pass, 395 of 395 |
| Rust library tests | `82f37f2` | 423 pass; the same one needs `netcoredbg` |
| Desktop: Tauri debugging, Node debugging | `82f37f2` | 20 of 20, 9 of 9 |
| Independent: two paused windows | `82f37f2` | 122 of 122 counted rounds |
| After both later merges: Node tests, Rust library tests | `d30f2d3` | 397 of 397; 425 pass and the same one needs `netcoredbg` |
| After both later merges: Tauri debugging, Node debugging | `d30f2d3` | 23 of 23, 9 of 9 |
| Desktop: TypeScript, side view, Rust trust | `4512e03` | 31 pass and 2 skipped, 6 of 6, 5 of 5 |

Known limits:

- Rust stopped on the signal `SIGUSR1` after many window reloads. WebKit's
  garbage collector sent it. Fixed in `d30f2d3` (`05f6c684`); attaching to a
  running Tauri app can still stop on it.
- Once, on `6c277c6`, a window stayed paused after Continue. It did not return
  in later runs and is not explained.
- The project's development server stayed if Craidd and its helper process were
  both killed. Fixed in `a668ae8` (`45fcd8f5`).
- LLDB can start slowly when the disk is busy, and Craidd ended the session after
  15 seconds. It now says so and waits up to 2 minutes. Fixed in `336a912`
  (`2f2c9152`).
- Only this Arch host was tested, not the other distributions' WebKitGTK.
- Debugging TypeScript in a browser is not included.

**Security, fixed after `7d2ef41`:** opening a Rust file no longer runs a `cargo`
or `rustc` that sits inside an open solution (`07a149b3`). The five new desktop
tests fail on the old app and pass on the new one.

**Security, for the operator to decide:** opening a Rust file still runs the
project's own build scripts, because `rust-analyzer` checks code with
`cargo check`. The [user guide](../wiki/Language-Intelligence.md) now says so.
Whether Craidd should ask first is open (`e3b32cd0`).

## Release gates

From the [quality gates](../uiux/public-release-quality-gates.md).

| Gate | State | What is missing |
| --- | --- | --- |
| PR-01 One candidate | Partly | Fourth candidate rejected; the fifth is frozen next (`5720d736`) |
| PR-02 Install and first launch | Partly | The second candidate passes on Mint, Fedora and Debian. Fifth candidate and Ubuntu (`9569c896`) |
| PR-03 Create, edit, build, debug | Partly | Rust, C/C++ and TypeScript have language servers. A person's first-use run (`1fa256d1`) |
| PR-04 Project creation | Scripted pass for Rust | Other templates and a person's review |
| PR-05 Debugger | Native, Node and Tauri window checks pass on the Arch host | C# needs `netcoredbg`; hover exists in the code but was not exercised here |
| PR-06 Linked windows | Scripted pass for servers and exit | Debug pairing in a VM |
| PR-07 Standard profiling | Workspace passes | Unity event loss K01 and layout items (`4f797fc4`) |
| PR-08 Imported metrics | Editor passes | Outdated suites repaired; the release-build suite waits for the frozen candidate; a person's review |
| PR-09 Profiling at scale | Not run | Release build needed |
| PR-10 Layout and keyboard | Menus pass; files open from the trees by keyboard | Scaling, sizes and accessibility. A tree row's menu has no key |
| PR-11 Data safety | Save checks pass, also on a VirtualBox share in Mint | Outside edits now show in open files; not yet tried on a shared folder. The file trees don't refresh by themselves |
| PR-12 Honest claims | Open | The README now says no binary release has been published (`c3ad3a81`, done). Claims must be checked again on the frozen candidate |

## Cleanup

- **Branches deleted: 124**, all listed with their commits in the
  [recovery record](evidence/2026-12-23/january-consolidation/deleted-branches.md).
  119 were fully in master; 5 had the same changes in master.
- **Worktrees removed: 3** (`bug-one-thread-step-lldb-version`,
  `bug-rust-comment-colour`, `intellisense-impl-f2ed97`): no uncommitted work,
  only build output. Ten entries for folders that no longer existed were
  cleared too.
- **Stash kept:** `9ef0ccf4`, one Unity package-settings file from
  `feat/unity/profiling-a-to-p`. The operator decides.

### Branches kept

| Branch | Why |
| --- | --- |
| `claude/lane-ubuntu-worktree-setup-34898c`, `claude/debian-13-vm-setup-18dd37`, `claude/linux-mint-vm-setup-ed91d8`, `claude/lane-setup-fedora-vbox-5c44e4` | The only VM evidence. The Debian and Ubuntu worktrees also hold uncommitted work (`26135ea2`) |
| `claude/angry-neumann-4e8757` | Patched C# debugger, draft for review (`573368b6`) |
| `docs/lsp-rust-switch` | IntelliSense on/off switch, not approved (`82499bd8`) |
| `verify/lsp-lifecycle-tools`, `-combined`, `-combined2`, `verify/lsp-stage-1b`, `-jobb`, `-crashfix-tools` | Test tools and fixtures, not product code |
| `docs/intellisense-plan`, `feat/intellisense-impl`, `feat/intellisense-verify`, `exp/lsp-1c-v18`, `fix/lsp-1b-toolchain`, `verify/dataloss-repro`, `verify/lsp-1c-step89-results`, `verify/lsp-1c-sticky-results`, `codex/profiling-metric-csv-m1` | Older or superseded, but each holds something not in master |
| `feat/integrated-console`, `fix/terminal-ibus-input`, `fix/confirmations-and-project-ids`, `verify/terminal-mint-x11`, `verify/buffer-identity-results`, `codex/public-release-readme`, `claude/release-shipping-policy-b4f527`, `claude/release-vm-verification-9def23`, `claude/new-lane-prompt-access-8ffded` | In master, but recent or open in another worktree |

Worktrees kept: the four VM lanes' worktrees (including `lane-ubuntu-build-cc2cdf0`,
which holds uncommitted lane scripts), `terminal-mint-x11`,
`new-lane-prompt-access-8ffded`, the two worker sessions' worktrees,
`intellisense-verify-0b263b`,
`Craidd-Studio-integrated-console` and all Codex worktrees.

## Outstanding jobs on CJB

Updated 25 December. Blockers are the three in the [verdict](#verdict).

| Job | Priority | Work |
| --- | --- | --- |
| `1fa256d1` | Blocker | Human acceptance on the candidate |
| `9569c896` | Blocker | Install, upgrade, downgrade and uninstall tests |
| `5720d736` | Blocker, last | Freeze the candidate, build once, rerun every gate |
| `9f917374` | High | Retest in the VMs what the host could not settle |
| `e3b32cd0` | High, decision | Whether to ask before a project's own build scripts run on opening |
| `697ce4d7` | High | Two builds in the clean Mint VM have the same program and contents; the package files differ. The build from the tag is open |
| `14ddabbd` | High | Choose and probe the C# language server |
| `4f797fc4` | High if Unity is advertised | Unity event loss, replay and profiler layout |
| `26135ea2` | Medium | Merge the four VM lanes' evidence |
| `82499bd8` | Medium | IntelliSense on/off switch and the other open decisions |
| `573368b6` | Medium | Review the patched C# debugger |
| `28624b28`, `d6d7bdd7` | Low to Medium | A refused attach repeats LLDB's advice without its security cost; test and contributor set-up gaps |
| `fe3a5a64` | Medium | Getting Started window after the last solution closes |
| `5d22fec2` | Medium | Terminal in the Fedora VM (use current master, not `0d04535`) |
| `ffee31f3` | Low | Two clangd gaps |
| `d336574b` | Low | Mixed line endings evened out on save |
| `3453631a` | Close | An earlier version of this consolidation; the operator can cancel it |


---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
