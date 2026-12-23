# Design: LSP Stage 4 — TypeScript and JavaScript through the TypeScript 7 native server

[Philosophy](../../../philosophies/ide_editor/intellisense/philosophy-intellisense.md) · [Stage 1 design](design-lsp-stage-1-rust.md) · [Stage 2 design](design-lsp-stage-2-clangd.md) · [Stage 3 design](design-lsp-stage-3-csharp.md) · [Three-language plan](plan-alpha-intellisense-three-languages.md) · [Working protocol](../../../working-protocol.md)

**Roadmap track:** Phase 3 language intelligence, Stage 4. See the [current roadmap](../../../roadmaps/Roadmap-v0.0.4A.md).

**Status:** **Proposal for review.** Nothing here is approved, and no product code is written. The TypeScript 7 server has **not been run**: it is not on this machine, and downloading it needs the operator's approval (S4-2).

**Applies to:** projects declared `typescript` or `javascript`, through a server from the user's own install.

**Governs:** which server is used, how a project reaches it, what Monaco's built-in TypeScript support still does, what the shared LSP code lacks, and what must be measured.

---

## The proposal in short

- Use **TypeScript 7's own language server**, `tsc --lsp --stdio`, version 7 or later, from the user's install. Craidd finds it and never installs or bundles it.
- One new adapter serves both languages. A Tauri project runs it beside `rust-analyzer`, each with its own files.
- Monaco's built-in TypeScript results are switched off wherever a server is in use, so nothing appears twice. With no server, Monaco gives basic help and the status chip says so.
- Craidd never runs a server from a project's `node_modules`, and turns off the server's own package downloads.

## Sources and how sure each claim is

**Verified** means checked here: in Craidd's code, in package metadata, or by a command. **Source** means read in the official source at the released tag, but not run. **Docs** means stated by the project's own pages. **Unchecked** items have a verification below. Pages: [TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) and [7.1](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/) announcements, [microsoft/TypeScript at v7.1.2](https://github.com/microsoft/TypeScript/tree/v7.1.2), [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server), [vtsls](https://github.com/yioneko/vtsls).

| Claim | Status |
|---|---|
| `typescript` 7.1.2 is npm's latest (17 December 2026), Apache-2.0. It ships `tsc` only; there is no `tsserver` | **Verified** (npm metadata) |
| The server starts with `tsc --lsp --stdio`. npm's `tsc` is a Node script that starts a native program from `@typescript/typescript-linux-x64`; that program needs no Node | Source |
| It offers completion with resolve, hover, definition, signature help, references, symbols, incremental sync and **pull** diagnostics; `tsconfig` problems are pushed | Source |
| It chooses the `tsconfig.json` or `jsconfig.json` for each file itself, including project references | Source |
| On Linux it watches files only if the client supports `didChangeWatchedFiles` registration, but accepts that notification from any client | Source |
| It runs `npm install` to fetch type packages unless `automaticTypeAcquisition` is off | Source |
| It can run programs a project names ("content mappers") only when the client sets `runExternalCode`, which is off by default | Source, Docs |
| It aims to check code as 6.0 does, but rejects options 6.0 deprecated, such as `target: es5`, `baseUrl` and `moduleResolution: node` | Docs |
| Its speed, memory, stability in Craidd, and whether it writes any files | **Unchecked** (V-T1, V-T2, V-T8) |
| Baseline: `tsserver` 6.0.2 on a copy of Craidd's `src` gave a first hover in 0.73–0.79 s, that file's diagnostics by 0.86–0.89 s, and used 421 MB. The copy held most, not all, of the type packages (351 files loaded) | **Verified** (two runs from memory-backed `/tmp`, on a busy machine) |

---

## Which server

| | **TypeScript 7 native** | `typescript-language-server` 6.1.0 | `@vtsls/language-server` 0.3.0 |
|---|---|---|---|
| Made by | Microsoft, part of TypeScript | Community, wraps `tsserver` | Community, wraps VS Code's extension |
| Licence | Apache-2.0 | Apache-2.0 | MIT |
| Needs | Nothing else once found | Node 22.22.2 or later, plus TypeScript 6 or earlier | Node 18 or later; carries TypeScript 5.9.3 |
| Installed size | 35 MB | 2.5 MB plus about 24 MB for TypeScript | 1.8 MB service package plus about 24 MB |
| TypeScript used | Its own, 7.x | The project's copy first, by default | Its own 5.9.3, by default |
| Outlook | Where TypeScript is going | Its README hopes TypeScript 7 will replace it | "Best-effort"; last npm change December 2025 |

**Recommendation: TypeScript 7 native.** It is one process with no Node dependency, it fits the shared client's pull path, and it does not run project code by default.

**The cost is version mismatch.** Craidd itself is on 6.0.3, the wizard creates `~5.8.3` projects, and many users are on 5.x or 6.x. The editor would then check with 7.x while the build uses the project's version. Microsoft states 7 is compatible with 6.0 apart from the removed options and some JavaScript inference. Neither Craidd's nor the wizard's `tsconfig.json` uses a removed option (**Verified**). Craidd handles the mismatch openly:

- It reads the version in `node_modules/typescript/package.json`, without running anything. If the major version differs, the chip's hover says "Editor: TypeScript 7.1.2. This project builds with 5.8.3."
- `tsconfig` errors from the server are shown as they arrive, so a removed option is visible and not a silent failure.
- Vue, Svelte, Astro, MDX and Angular templates are outside this stage.

`typescript-language-server` is the fallback choice if V-T1 fails or exact version matching is required. It would be a second implementation behind the same adapter, not a rewrite. vtsls is not recommended: it adds a third-party layer and an older TypeScript.

---

## Finding the server, and trust

- **Catalog:** `typescript` and `javascript` gain a `language_server` role, `tsc`. It counts only if `tsc --version` reports 7 or later. An older one gives "TypeScript 6.0.2 found; IntelliSense needs 7 or later". This machine is in that state.
- **Where Craidd looks:** the path set in Preferences, then `PATH`, then `~/.npm-global/bin`. A desktop launch often lacks npm and nvm folders on `PATH`, so the Preferences path is the reliable route.
- **Launch:** Craidd resolves the npm script to the native program beside it and starts that, so Node need not be on `PATH`. If it cannot, it starts the script.
- **Build commands are untouched.** `resolve_known_program` looks names up in the catalog, so adding `tsc` would capture a user's own `tsc` build step. The new role is excluded there, with a test.
- **Project code never runs.** A server in `node_modules` is code the project supplies, and opening a folder is not consent to run it. Craidd refuses a server path inside the open solution, including through a symlink, and never sets `runExternalCode`. A later opt-in would need its own trust design (S4-4).
- **No hidden network use.** Automatic type downloads are off. Craidd runs no `npm install`.

## Projects, roots and files

**Routing is unchanged.** The deepest owning project decides. In a wizard Tauri project, `<name>.craidd` (`typescript`) owns `src/` and `src-tauri/src-tauri.craidd` (`rust`) owns the Rust files, so both servers run and neither receives the other's documents.

**Root**, first match, never above the solution folder:

1. the nearest folder, from the project upwards, with `pnpm-workspace.yaml` or a `package.json` that has `workspaces`;
2. the nearest with `tsconfig.json`, `jsconfig.json` or `package.json` (this covers a frontend project declared at `src`);
3. the project folder.

`ProjectRef` gains the solution root for this. The server finds each file's `tsconfig` and follows references, so Craidd parses neither. **Identity** stays `(implementation and version, root, configuration)`: packages in one monorepo, and a TypeScript and a JavaScript project with the same root, share one server. Unrelated roots get separate ones.

| Extension | Language id sent |
|---|---|
| `.ts` `.mts` `.cts` | `typescript` |
| `.tsx` | `typescriptreact` |
| `.js` `.mjs` `.cjs` | `javascript` |
| `.jsx` | `javascriptreact` |

The id matters: the server uses it before the file name to decide whether JSX is allowed. JavaScript errors follow `checkJs`, as in other editors.

**Before `npm install`** every import is unresolved. If `package.json` lists dependencies and no `node_modules` exists between the project and the solution root, diagnostics are marked provisional, as for a missing compilation database, and the chip says "Run npm install, then ↻ Restart".

**Files changed outside the editor.** The server will not watch files on Linux unless Craidd offers to. Craidd sends `didChangeWatchedFiles` for files it saves, creates, renames or deletes. When its window regains focus, it also compares the timestamps of the config files and of source files under the root (skipping `node_modules` and build folders, with a fixed limit) and reports differences. Anything else, such as a branch switch in Craidd's own terminal or a fresh `npm install`, needs ↻ Restart. A real watcher is the deferred decision R-5, not reopened here.

---

## Monaco's built-in TypeScript support

Today Monaco's worker (TypeScript 5.9.3) answers for every `.ts` and `.js` file. Craidd never configures it. It sees only open files, so it can report false "cannot find module" errors. Left on, it would duplicate every server result.

Monaco registers those features **once**, when the first file of the language opens, so they cannot be switched per file later. Therefore:

- At startup Craidd turns off all of Monaco's own TypeScript and JavaScript features except formatting, which nothing else provides and which runs only on request.
- Craidd registers a **basic-help fallback** that calls the same worker, but only for a document that has no server.

| Document state | Who answers | Chip |
|---|---|---|
| Server running | Server only | `typescript`, ready |
| Server starting | Nobody yet, so results do not change source midway | Starting |
| No server, too old, failed or stopped | Monaco: completion, hover, definition and signature help within open files; **syntax errors only** | The reason, plus "basic help only" |
| File in no TypeScript or JavaScript project, or `CRAIDD_LSP=0` | Monaco, as above | None, as today |

When a server takes over a document, its fallback markers are cleared first. The worker starts only on its first request, so a session that never formats or needs the fallback should not pay for it (V-T4). Highlighting other uses of a word falls back to Monaco's plain text match beside a server. Monaco's rename and quick fixes edit open files only, so they stay available only in documents without a server (S4-7).

## Linked windows

The registry is already per window, so this needs no new mechanism. Two windows on one project run two servers with separate documents and diagnostics. A parked window keeps its server, closing one stops only its own process tree, and ↻ Restart affects one window. The cost is memory, measured in V-T3.

---

## What has to change

**Reused as is:** framing, session states, process supervision, delivery, document sync, both diagnostic routes, routing, launch gate, hover, definition, signature help, chip and Output.

| Shared gap | Change | Size, with tests |
|---|---|---|
| The server sends `client/registerCapability` for configuration changes without asking whether Craidd supports it. Craidd answers with an error; by the source, the server only logs that | Accept that one registration; still refuse others | 40 lines |
| `workspace/configuration` returns one section, equal to the init options. This server asks for four: `js/ts`, `typescript`, `javascript`, `editor` | Keep settings apart from init options, keyed by section. Rust and clangd replies must not change by a byte | 100 |
| `workspace/didChangeWatchedFiles` is never sent | Send it on Craidd's file operations and the focus check | 250 |
| Every completion item from this server carries `data`, so Craidd's safe-accept path would take all of them and offer none with several cursors | Let the adapter say which items need it: here, those with an import or other extra edit | 60 |
| Only `Cargo.toml` edits trigger a project re-check | Ask the adapter about `tsconfig*.json`, `jsconfig.json`, `package.json` and workspace files | 60 |
| `ProjectRef` has no solution root | Add it | 30 |
| **New:** `typescript_adapter.rs`, catalog and discovery | Adapter for both languages | 850 |
| **New:** Monaco switch-off and fallback, extension list | Frontend | 400 |

About **1,800 lines**, half of them tests. No new crate or npm dependency.

## Provisioning and packaging

| Question | Answer |
|---|---|
| What Craidd ships | Nothing new. `.deb` and `.rpm` contents, size and dependencies are unchanged |
| What the user installs | TypeScript 7, for example with `npm install -g typescript`. This also changes their global `tsc`; a separate folder plus the Preferences path avoids that. Arch's package is still 6.0.3 (**Verified**); other distributions are Unchecked |
| Offline | Works once installed, subject to V-T8 |
| If Craidd bundled it instead | About 31 MB more unpacked per package, an Apache-2.0 licence and notice to carry, and Craidd owning its updates. It also breaks the working protocol's "No bundling of tools" |

**Recommendation: do not bundle.** The missing-server message must therefore name the exact command and the Preferences setting. Craidd shows the command and never runs it.

---

## Testing

- **Rust, no real server:** version check (6 refused, 7 accepted), launcher resolution, refusal of a path inside the solution, root rules, shared and separate identities, language ids, settings by section, accepted registration, provisional state, a user's `tsc` build step unaffected, and unchanged Rust and clangd replies.
- **Node:** the fallback answers only without a server, takeover clears its markers, every extension is bound, plain completions keep several cursors.
- **Real IDE,** through `tests/ui` on port 1440 and off the live desktop: a scratch copy of Craidd's source, a wizard Tauri project and a plain TypeScript project. All five features in `.ts`, `.tsx`, `.js` and `.jsx`, then Rust and C++ again.

## Verification

| # | Question | Feeds |
|---|---|---|
| V-T1 | Does the 7.1.2 server start and stay up under Craidd's client, with all five features? | S4-1 |
| V-T2 | Memory and time to first result on Craidd's source, against the 421 MB and 0.8 s baseline | S4-1 |
| V-T3 | Two windows on one project: isolation, closing one, restart, memory | Acceptance |
| V-T4 | No duplicate results in any document state; does the worker stay unstarted while a server is used? | S4-6 |
| V-T5 | Tauri project: both servers at once, and which documents each received | Acceptance |
| V-T6 | Changes made in the editor, on focus, and by `npm install` while running | S4-5 |
| V-T7 | Definition into TypeScript's own library files: a real path or a virtual one Craidd cannot open? | Definition |
| V-T8 | Does the server write files or use the network with downloads off? | Trust, offline |
| V-T9 | A 5.x project with a removed option: what does the user see? | S4-1 |

## Not in Stage 4

Bundling or installing TypeScript; rename, code actions and formatting through the server; Vue, Svelte, Astro, MDX and Angular templates; ESLint; servers from `node_modules`; a native file watcher; automatic restart.

---

## Decisions for the operator

All are open.

1. **S4-1. Server.** TypeScript 7 native only, or also `typescript-language-server` for projects on 5.x and 6.x? Recommend **native only first**, with the version difference shown. Revisit after V-T1, V-T2 and V-T9.
2. **S4-2. Download for testing.** The next leg cannot test without it. Recommend **approving** two downloads from npm's registry: `typescript` 7.1.2 with its Linux package (35 MB installed), and the wizard project's own dependencies (size not measured). Both go into a scratch folder with install scripts off; the global `tsc` stays 6.0.2.
3. **S4-3. Provisioning.** User-installed or bundled? Recommend **user-installed**, keeping the no-bundling rule.
4. **S4-4. Project servers.** May Craidd run a server from a project's `node_modules`? Recommend **no**. Reading its version number is allowed.
5. **S4-5. File changes.** Craidd's own file operations plus a check on focus, or a real watcher now? Recommend **the first**, with ↻ Restart as the named limit.
6. **S4-6. No server.** Monaco's basic help with a clear label, or nothing? Recommend **basic help, syntax errors only**. This is less than today: projects without a server lose Monaco's type errors, some of which are false.
7. **S4-7. Monaco's rename and quick fixes.** Keep them beside a server? Recommend **off for server-backed documents**, because they change open files only and can leave the rest of the project broken. Users lose rename there until a later stage.
8. **S4-8. Automatic type downloads.** Recommend **off**, with no setting in this stage. Plain JavaScript projects get weaker results for packages without types.
9. **S4-9. Claim and default.** Recommend **"experimental"**, with the same on/off treatment as Rust. Stage 1 decision 61 is still unapproved, and nothing here depends on it.

---

*Last updated: 23 December 2026 (Stage 4 proposal, for lead review). Author: ShinkuKira21*
*This document is a design.*
