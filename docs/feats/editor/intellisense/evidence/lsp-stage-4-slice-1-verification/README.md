# Evidence: verification of LSP Stage 4, slice 1

[Results](../../verification-lsp-stage-4-slice-1.md)

- `scripts/`: the checks written for this verification. A failing test here is a recorded finding.
- `logs/`: the output of each script, and of the implementer's own suite.
- `screenshots/`: taken by the scripts, 1280×800, on a private headless display.

## Second round

`round-2/` has the logs and screenshots for the fixes at `7d950c5`. Run `recheck-park.test.mjs` (`CONTROL=1` for the side view without hiding) and `recheck-trust.test.mjs` as below, on a build of that commit. For `master`, point `CRAIDD_UI_APP` at a build of `d0bf396`.

## About the logs

- They were added on 24 December, after the reports' commits: the repository ignores folders named `logs`. The home folder in paths is written as `~`.
- `round-2/logs/impl-first-1.log` to `-3.log` are the three reruns of the Go to Definition test.
- Not saved: the second round's `projects` run that passed 7 of 7. The wizard-only rerun wrote over its log, so `round-2/logs/projects.log` shows the wizard test alone.
- Earlier runs with script faults were also written over or left out. The logs hold the runs the report counts, apart from the one above.

## Run them again

Work in a copy of the repository under `/tmp`, at commit `6951b2b`, with these scripts copied in at the same path.

```sh
npm ci --offline
npm run test:ui:build
```

Start a private display, for example `weston --backend=headless --socket=wl-verify` with `Xwayland :97` inside it. Then:

```sh
export DISPLAY=:97 GDK_BACKEND=x11 CRAIDD_TEST_TS7=/folder/with/tsc7 CRAIDD_TEMPLATE=rust-tauri-react
unset WAYLAND_DISPLAY
node --test --test-concurrency=1 docs/feats/editor/intellisense/evidence/lsp-stage-4-slice-1-verification/scripts/linked.test.mjs
```

- `craidd-source.test.mjs` and `fallback-vite-env.test.mjs` need `CRAIDD_SRC`: a copy of the repository with `node_modules`, a `lab.cln` and a `Craidd.craidd` (`language = "typescript"`, `root = "."`). `NO_SERVER=1` runs the first one without a server.
- `probe-crossfile-fixes.mjs` needs `TS7`: the native `tsc` program.
- "No server" cases drop every `PATH` entry containing `npm-global` or `ts7`. Change that filter if your `tsc` is elsewhere.

---

*Last updated: 24 December 2026 (Stage 4 slice 1 verification). Author: ShinkuKira21*
*This document is a record.*
