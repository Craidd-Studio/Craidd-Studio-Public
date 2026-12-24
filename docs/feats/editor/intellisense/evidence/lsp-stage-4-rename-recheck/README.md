# Evidence: recheck of the Stage 4 rename fixes

- `scripts/`: `commonjs`, `shorthand`, `f2-only`, `bytes` and `paths` tests. They share `lib.mjs` and `run-case.mjs`.
- `logs/`: the output of each run.
- `screenshots/`: the three layouts that break.

## About the logs

- `commonjs.log` is the listed cases. Its "exported object" case reads BROKEN because the script then printed the object's key names, which a rename changes. The case was fixed and rerun.
- `commonjs-unusual.log` is a rerun: a later run wrote over the first output. The results were the same.
- `reg-suite.log` has 3 failures and `reg-suite2.log` 26. Both are run faults: TypeScript 7 was on `PATH`, then `cargo test` had rebuilt the app without its frontend. `reg-suite3.log` is the valid run.
- `reg-writes.log` stops early in its first test, as at `06437ae`: the script's limit after an open file changes. `reg-writes-rest.log` runs the remaining cases.
- `reg-tabs.log` fails the link case, as at `06437ae`.
- The home folder in paths is written as `~`.

## Run them again

Copy the repository to a folder under `/tmp`, copy `scripts/` to the same path there, build with `npm run test:ui:build`, and set `CRAIDD_TEST_TS7` to the folder that holds `tsc` 7.1.2. Then `node --test` each script.

---

*Last updated: 24 December 2026 (Stage 4 rename recheck). Author: ShinkuKira21*
*This document is a record.*
