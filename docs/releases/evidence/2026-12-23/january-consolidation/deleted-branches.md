# Deleted local branches: recovery record

**Status:** Record, 23 December 2026. Part of the
[January 2027 readiness report](../../../january-2027-readiness.md).

To restore one: `git branch <name> <commit>`. No remote branch was deleted.

## Fully contained in master (119)

These commits stay in master's history, so they can always be restored.

| Branch | Commit |
| --- | --- |
| `claude/admiring-sanderson-a218ca` | `4d61dd02e41b` |
| `claude/bug-one-thread-step-lldb-version` | `299962827ab4` |
| `claude/bug-rust-comment-colour` | `e7a63f7b6a84` |
| `claude/docs-local-craidd-studio-7e13a1` | `462672954428` |
| `claude/experiment-lead-worker-setup-7ea1c3` | `1eb77f6da6dc` |
| `claude/intellisense-multi-lang-strategy-4d6828` | `b0ebb90adbf0` |
| `claude/intellisense-plan-008da2` | `cc266b041696` |
| `claude/ldi-debugging-window-config-14dccd` | `5abb4279996c` |
| `claude/linked-session-isolation-6f0213` | `5fa798007e38` |
| `claude/linux-package-test-bugs-733bab` | `a7839d69e7ca` |
| `claude/linux-tester-journey-7a67dc` | `4072c1696f5f` |
| `claude/merge-fix-branches-393a9b` | `cc2cdf017c26` |
| `claude/profiler-workspace-modes-review-35a7a7` | `cd6a8bb9e8ff` |
| `claude/sad-pascal-7547b4` | `a8aad8ce7c30` |
| `claude/unity-managed-csharp-debug-f608c1` | `cd6a8bb9e8ff` |
| `claude/unity-profiling-uiux-review-f171f9` | `cd6a8bb9e8ff` |
| `claude/vm-build-disk-allocation-240f75` | `409c7fa257a2` |
| `codex/markdown-docs` | `ac78384c8ecf` |
| `codex/prerelease-integration` | `c3e3d37f20dd` |
| `codex/profiling-perf-timed` | `464e40748877` |
| `codex/profiling-profiler-ui` | `48e9c4d3bda6` |
| `codex/restore-mt-window-ownership` | `28ca696ee7ac` |
| `docs/lsp-1b-summary` | `c0ce25d9cc0b` |
| `docs/lsp-1b-summary-2` | `a9c7134929a7` |
| `docs/lsp-1b-v18` | `29178a7501f9` |
| `docs/lsp-1b-wording` | `77627c2f1eb6` |
| `docs/lsp-1c-decisions` | `32e737245148` |
| `docs/lsp-1c-f3` | `48aca5f564d7` |
| `docs/lsp-1c-plan` | `a6d8a5754b34` |
| `docs/lsp-1c-summary` | `c0b7fb1b06f4` |
| `docs/lsp-a6-applied` | `e62587f80db0` |
| `docs/lsp-alpha-three-languages` | `5513c02b0ff7` |
| `docs/lsp-architect-decisions` | `c0b4d7900c22` |
| `docs/lsp-memory-proposal` | `5f66c642db5c` |
| `docs/lsp-results-cleanup` | `b5b17fe4da52` |
| `docs/lsp-stage-2-clangd` | `93e1bea4ff65` |
| `docs/profiler-workspace-modes` | `14bb71500604` |
| `docs/unity-profiling-acceptance-review` | `2cf8bd98e5dd` |
| `exp/lsp-1c-f3-probe` | `47010e2bf390` |
| `exp/lsp-1c-monaco-verify` | `5975ef1eb395` |
| `feat/create-project` | `ac78384c8ecf` |
| `feat/intellisense-ws` | `2828670ef7e9` |
| `feat/lsp-1c-step0` | `410750e20396` |
| `feat/lsp-1c-step1` | `ee2766d58988` |
| `feat/lsp-1c-step2` | `36c4ba0b1b05` |
| `feat/lsp-1c-step3` | `2be3b90f8336` |
| `feat/lsp-1c-step4` | `97cc915ea3fc` |
| `feat/lsp-1c-step5` | `e0538ca31dc5` |
| `feat/lsp-1c-step6` | `867ba5c87d4e` |
| `feat/lsp-1c-step7` | `6f230e91f931` |
| `feat/lsp-1c-step89` | `195dfed6e3db` |
| `feat/lsp-stage-1b` | `448f6e5c5991` |
| `feat/lsp-stage-1c` | `14f37cad1a52` |
| `feat/lsp-stage-2-clangd` | `197bb6274ab2` |
| `feat/unity-support` | `5b836318070d` |
| `feat/unity/debug-a-to-p` | `8bac01edf9bf` |
| `feat/unity/feat/csv-profiling` | `84794af3bed9` |
| `feat/unity/profiling-a-to-p` | `38d36646a6ba` |
| `fix/editor-external-reload` | `ae878e860c45` |
| `fix/lsp-1b-attach-keys` | `ab52d83699b2` |
| `fix/lsp-1b-change-flush` | `a203c100dfd3` |
| `fix/lsp-1b-flaky-script-tests` | `f1c518621cde` |
| `fix/lsp-1b-restart-on-error` | `51ad0d914afe` |
| `fix/lsp-1b-restart-on-watcher` | `872e94daec8c` |
| `fix/lsp-1b-toolchain-2` | `345eb37a32e4` |
| `fix/lsp-1c-ended-sticky` | `9bb0805ccbd5` |
| `fix/lsp-1c-multicursor` | `dfbddefea863` |
| `fix/lsp-1c-rebind` | `704d9a686e19` |
| `fix/lsp-buffer-identity` | `e6927b42ea35` |
| `fix/lsp-close-solution-markers` | `0efc4d92e34d` |
| `fix/lsp-parked-solution-close` | `f93ebf5e387b` |
| `fix/lsp-stage-2-ide-issues` | `1feb3f90fa76` |
| `fix/save-conflict-identity` | `e374af9cab4d` |
| `fix/save-typed-during-write` | `08ac1aa3533c` |
| `lead/int-1c-final` | `14f37cad1a52` |
| `lead/int-3` | `dd02020a7938` |
| `lead/int-4` | `d5bac36ddbff` |
| `lead/int-5` | `908391543bed` |
| `lead/int-6` | `448f6e5c5991` |
| `lead/lsp-1b-candidate` | `1ab81d5d9e66` |
| `lead/lsp-1b-findings-rebased` | `2a9f4ee4f2b5` |
| `lead/lsp-1b-integrate` | `0778c9e111c4` |
| `lead/lsp-1b-integrate-2` | `e62474db5b00` |
| `perf/arch-studio` | `2cf8bd98e5dd` |
| `perf/os-merge` | `2cf8bd98e5dd` |
| `skira21/lanes/bug-fixes` | `1183a464950f` |
| `uiux/ui-harness` | `280b1d835e2b` |
| `verify/b403fb7-merge-results` | `e5258d67a394` |
| `verify/lsp-1b-toolchain-results` | `7a1813300d56` |
| `verify/lsp-1c-rebind-results` | `838cb9ef4aee` |
| `verify/lsp-1c-step10-results` | `f20a31eaf2d5` |
| `verify/lsp-1c-step2-results` | `fa7fb40e6a7b` |
| `verify/lsp-1c-step4-results` | `7750ea81aeee` |
| `verify/lsp-1c-step6-results` | `d2856d9e00b1` |
| `verify/lsp-1c-step7-results` | `b1358bd23363` |
| `verify/lsp-1c-u25-results` | `0e7bf3419cf8` |
| `verify/lsp-close-markers-results` | `882045ffed76` |
| `verify/lsp-f1-f3` | `89d1459a50f3` |
| `verify/lsp-f3-repro` | `fbe59f2f3ea0` |
| `verify/lsp-stage-1b-attachfix-results` | `bc37b2db86d6` |
| `verify/lsp-stage-1b-candidate-results` | `17dd57a00e6b` |
| `verify/lsp-stage-1b-crashfix-results` | `2631cac09391` |
| `verify/lsp-stage-1b-final-results` | `ce2a80112438` |
| `verify/lsp-stage-1b-jobb-results2` | `7af81ae9f292` |
| `verify/lsp-stage-1b-jobb-results3` | `61dc2cbde485` |
| `verify/lsp-stage-1b-jobb-results4` | `21c926d87bf0` |
| `verify/lsp-stage-1b-jobb-results5` | `63f2390191f3` |
| `verify/lsp-stage-1b-jobb-results6` | `fcb891adde9c` |
| `verify/lsp-stage-1b-jobb-results7` | `1cf4c314e7cb` |
| `verify/lsp-stage-1b-jobb-results8` | `7bc8d2a0c3de` |
| `verify/lsp-stage-1b-jobb-results9` | `909de3ff3b14` |
| `verify/lsp-stage-1b-misc-results` | `fa6c959af77f` |
| `verify/lsp-stage-1b-r6a-results` | `2fe859ff34b4` |
| `verify/lsp-stage-1b-repair-results` | `6ef1c21613a7` |
| `verify/lsp-stage-1b-restart-results` | `28452504de59` |
| `verify/lsp-stage-1b-results` | `ea33c1e77439` |
| `verify/lsp-lifecycle-results` | `bca909bc8445` |
| `verify/lsp-stage-2-probes` | `ee7e7f7385e1` |
| `verify/lsp-stage-2-results` | `74dd99ec6f6a` |

## Same changes already in master under other commits (5)

`git cherry master <branch>` listed no change missing from master. Git may
remove these exact commits when it next cleans up; their content stays.

| Branch | Commit |
| --- | --- |
| `claude/blissful-hopper-bc6a74` | `ff60aa96364f` |
| `docs/lsp-1b-findings` | `05e1d3350780` |
| `docs/lsp-1b-findings-2` | `1b1791f91ac5` |
| `docs/lsp-1b-findings-3` | `dbe2d647b781` |
| `verify/lsp-stage-1b-jobb-results` | `796946582252` |

---

*Last updated: 23 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
