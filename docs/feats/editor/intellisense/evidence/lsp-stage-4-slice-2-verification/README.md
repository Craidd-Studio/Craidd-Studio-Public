# Evidence: slice 2 verification

[Report](../../verification-lsp-stage-4-slice-2.md)

- `scripts/`: the attacks. Each runs the built app in the UI harness on disposable projects.
- `logs/`: their output. Lines starting `#` are the observations. `-first` and `-second` are earlier runs with script faults, kept for what they showed.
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
