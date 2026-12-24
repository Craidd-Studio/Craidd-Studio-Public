# Evidence: independent check of Node and Tauri window debugging

Report: [verification](../../verification-typescript-debugging.md). Commit
`d54a549`, 24 December 2026.

## Scripts

`scripts/` holds `existing.test.mjs` (Rust, C++), `node.test.mjs`,
`tauri.test.mjs`, their helpers `lib.mjs` and `web.mjs`, and the runner
`vrun.sh`, which has this session's scratch paths in it. They run from this
folder inside a copy of the repository. `tauri.test.mjs` needs `TW`, a disposable
Tauri project on port 1461. The window and Rust code used are the `.txt` files.

## Logs

One file for each run; lines starting `#` are what was observed. The logs record,
and seldom assert: a test marked passing means its steps ran.

- `node.log`: its first case failed because my script hovered over a comma, and
  its browser probe printed its own source. Both are redone in `node-ts-port.log`.
- `tauri-flow.log`: did not reach a window step that calls Rust; see
  `tauri-stepcall.log`.
- `tauri-stepcall.log`: the first Step over in Rust stays on line 8 because my
  breakpoint was still on it. `tauri-why-stuck.log` steps without it.
- `tauri-both.log`: "rust chosen" chose the window again; Rust continuing first
  is in `tauri-order1.log`.

Earlier runs that failed for reasons outside Craidd were overwritten: the first
Tauri build and the first release build ran out of space in `/tmp`, and a first
edit-while-paused script saved over its own outside change and met Craidd's
"newer version on disk" dialog.

---

*Last updated: Phase 3.y, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
