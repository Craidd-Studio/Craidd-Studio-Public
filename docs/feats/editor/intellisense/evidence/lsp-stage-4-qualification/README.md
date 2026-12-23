# Stage 4 qualification scripts and logs

Used for the [qualification results](../../results-lsp-stage-4-qualification.md). Each `NN-*.mjs` or `NN-*.py` has its output in `output/NN.txt`, with paths shortened and lines cut at 1,500 characters. They are test clients, not product code.

- Set `TS7` to the native program, `node_modules/@typescript/typescript-linux-x64/lib/tsc`, from a scratch install of `typescript@7.1.2`. The first lines of each script show its arguments.
- `make-wizard-project.py <repository> <output>` writes the wizard's Tauri project from its template source.
- `12-watcher.py` is a throwaway prototype, started by `12-watcher-e2e.mjs`.
- Always use scratch folders: the scripts delete and recreate their own test projects inside the folder they are given.
- Log 15 was run with `DROP=2307,2792,2875,2347,2503,7016,2882,2580,2582,2591,2686`.

*Last updated: 23 December 2026 (Stage 4 qualification). Author: ShinkuKira21*
*This document is a record.*
