# Evidence: slice 2 verification

[Report](../../verification-lsp-stage-4-slice-2.md)

- `scripts/`: the attacks. Each runs the built app in the UI harness on disposable projects.
- `logs/`: their output. Lines starting `#` are the observations. `-first` and `-second` are earlier runs with script faults, kept for what they showed.
- The logs were added after the report's commit: the repository ignores folders named `logs`.
- A later run with the same script name wrote over an earlier log. These outputs were seen during the check but are not saved:
  - `v2-bom.log`: the typing control and the first rename run. The control kept the mark in `lf.ts` (opened first), `crlf.ts` and `lf2.ts`; the rename lost it in `lf.ts`. The log holds only the three open-order runs. `v2-tabs.log` still shows the loss.
  - `v2-restore.log`: the first two runs after `git checkout`. It holds only the last run, with and without a rename.
  - `v2-hide.log`: a first run that could not tell whether the window had gone.
- `screenshots/`: the main findings.

| Script | What it tries |
|---|---|
| `meaning` | Kinds of name, bytes, clashes |
| `u2028` | Unusual line separators |
| `tabs`, `bom` | Background tabs, byte-order mark, line endings |
| `mark-matrix` | Byte-order mark by place typed and way shown; added with the fix |
| `writes`, `race` | Changes and faults around the write |
| `revert`, `restore` | Revert, and Git after a rename |
| `gating`, `hide`, `refusals` | Leaving, hiding, refusals |
| `real`, `shorthand` | Real projects, shorthand properties |

To run one, copy the repository to a scratch folder, build it there with `npm run test:ui:build`, then:

```sh
CRAIDD_TEST_TS7=/folder/with/tsc7 node --test --test-concurrency=1 docs/feats/editor/intellisense/evidence/lsp-stage-4-slice-2-verification/scripts/<name>.test.mjs
```

`real` also needs `CRAIDD_COPY`: a Git clone of the repository under `/tmp` with `node_modules` and a committed `lab.cln`.

---

*Last updated: 24 December 2026 (Stage 4 slice 2 verification). Author: ShinkuKira21*
*This document is a record.*
