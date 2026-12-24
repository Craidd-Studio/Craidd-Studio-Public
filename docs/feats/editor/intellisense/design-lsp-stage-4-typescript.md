# Design: LSP Stage 4 — TypeScript and JavaScript through the TypeScript 7 native server

[Philosophy](../../../philosophies/ide_editor/intellisense/philosophy-intellisense.md) · [Stage 1 design](design-lsp-stage-1-rust.md) · [Stage 2 design](design-lsp-stage-2-clangd.md) · [Stage 3 design](design-lsp-stage-3-csharp.md) · [Qualification results](results-lsp-stage-4-qualification.md) · [Three-language plan](plan-alpha-intellisense-three-languages.md) · [Working protocol](../../../working-protocol.md)

**Roadmap track:** Phase 3 language intelligence, Stage 4. See the [current roadmap](../../../roadmaps/Roadmap-v0.0.4A.md).

**Status:** **Approved. Slice 1 is accepted ([results](results-lsp-stage-4-slice-1.md)); slice 2, rename, is built and awaits review ([results](results-lsp-stage-4-slice-2.md)).** The operator approved every decision on 23 December 2026, as listed under [Decisions](#decisions-for-the-operator). The real TypeScript 7.1.2 server was [tested](results-lsp-stage-4-qualification.md) outside the IDE and passed. Slice 1 is everything below except server-backed rename (S4-7c), which is slice 2. Both are in January's scope.

**Applies to:** projects declared `typescript` or `javascript`, through a server from the user's own install.

**Governs:** which server is used, how a project reaches it, what Monaco's built-in TypeScript support still does, what the shared LSP code lacks, and what must be measured.

---

## The proposal in short

- Use **TypeScript 7's own language server**, `tsc --lsp --stdio`, version 7 or later, from the user's install. Craidd finds it and never installs or bundles it.
- One new adapter serves both languages. A Tauri project runs it beside `rust-analyzer`, each with its own files.
- Monaco's built-in TypeScript results are switched off wherever a server is in use, so nothing appears twice. With no server, Monaco keeps today's help, type errors included, with its false errors reduced.
- Craidd watches the project's files, so Git, other editors, generators and `npm install` need no restart.
- Craidd never runs a server from a project's `node_modules`, and turns off the server's own package downloads.

## Sources and how sure each claim is

**Tested** means seen with the real 7.1.2 program ([results](results-lsp-stage-4-qualification.md)). **Verified** means checked in Craidd's code, in package metadata, or by a command. **Docs** means stated by the project's own pages. Pages: [TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) and [7.1](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/) announcements, [microsoft/TypeScript at v7.1.2](https://github.com/microsoft/TypeScript/tree/v7.1.2), [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server), [vtsls](https://github.com/yioneko/vtsls).

| Claim | Status |
|---|---|
| `typescript` 7.1.2 is npm's latest (17 December 2026), Apache-2.0. It ships `tsc` only; there is no `tsserver` | **Verified** (npm metadata) |
| The server starts with `tsc --lsp --stdio`. npm's `tsc` is a Node script that starts a native program from `@typescript/typescript-linux-x64`; that program needs no Node | **Tested** |
| It offers completion with resolve, hover, definition, signature help, references, symbols, incremental sync and **pull** diagnostics; `tsconfig` problems are pushed | **Tested**, except symbols |
| It chooses the `tsconfig.json` or `jsconfig.json` for each file itself, including project references | **Tested** |
| On Linux it watches files only if the client supports `didChangeWatchedFiles` registration, but accepts that notification from any client | **Tested** |
| It runs `npm install` to fetch type packages unless `automaticTypeAcquisition` is off in the settings Craidd returns | **Tested** |
| It can run programs a project names ("content mappers") only when the client sets `runExternalCode`, which is off by default | Docs and source; not tested |
| It aims to check code as 6.0 does, but rejects options 6.0 deprecated, such as `target: es5`, `baseUrl` and `moduleResolution: node` | Docs; the rejections are **Tested** |
| On Craidd's source, the first hover takes 35 ms and memory is 106 MB, against 634 ms and 411 MB for `tsserver` 6.0.2 | **Tested** |
| It writes no files and works without a network, with downloads off | **Tested** |
| Its behaviour inside Craidd | **Unchecked** (V-T1) |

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

**The cost is version mismatch.** Craidd itself is on 6.0.3, the wizard creates `~5.8.3` projects, and many users are on 5.x or 6.x. The editor would then check with 7.x while the build uses the project's version. Microsoft states 7 is compatible with 6.0 apart from the removed options and some JavaScript inference. Neither Craidd's nor the wizard's `tsconfig.json` uses a removed option (**Tested**), but a new wizard project still shows one false error, on `import './style.css'`; the template needs a `vite-env.d.ts`. Craidd handles the mismatch openly:

- It reads the version in `node_modules/typescript/package.json`, without running anything. If the major version differs, the chip's hover says "Editor: TypeScript 7.1.2. This project builds with 5.8.3."
- `tsconfig` errors from the server are shown as they arrive. Its text says to remove the option, which is wrong for a 5.x build, so when versions differ Craidd adds: "TypeScript 7 no longer supports this option. Your build is not affected."
- `baseUrl` is the serious case: without `paths`, every import that relies on it is falsely reported missing. The chip then says so. Craidd does not rewrite `tsconfig.json`.
- Vue, Svelte, Astro, MDX and Angular templates are outside this stage.

`typescript-language-server` remains the choice if exact version matching is later required. It would be a second implementation behind the same adapter, not a rewrite. vtsls is not recommended: it adds a third-party layer and an older TypeScript.

---

## Finding the server, and trust

- **Catalog:** `typescript` and `javascript` gain a `language_server` role, `tsc`. It counts only if `tsc --version` reports 7 or later. An older one gives "TypeScript 6.0.2 found; IntelliSense needs 7 or later". This machine is in that state.
- **Where Craidd looks:** the path set in Preferences, then `PATH`, then `~/.npm-global/bin`. A desktop launch often lacks npm and nvm folders on `PATH`, so the Preferences path is the reliable route.
- **Launch:** Craidd resolves the npm script to the native program beside it and starts that, so Node need not be on `PATH`. If it cannot, it starts the script.
- **Build commands are untouched.** `resolve_known_program` looks names up in the catalog, so adding `tsc` would capture a user's own `tsc` build step. The new role is excluded there, with a test.
- **Project code never runs.** A server in `node_modules` is code the project supplies, and opening a folder is not consent to run it. Craidd refuses a server path inside a solution open in any window, including through a symlink and before asking its version, and never sets `runExternalCode`. A later opt-in would need its own trust design (S4-4).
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

**Before `npm install`** every import is unresolved. If `package.json` lists dependencies and no `node_modules` exists between the project and the solution root, diagnostics are marked provisional, as for a missing compilation database, and the chip says "Run npm install". Results then correct themselves.

### Files changed outside the editor

The server does not watch files on Linux, so Craidd must tell it. A check on focus alone misses the most common case: Git or a generator run in **Craidd's own terminal**, where the window never loses focus. So this **replaces R-5** with a small native watcher:

- **What it watches:** folders under the server root, through Linux's inotify, using the `libc` crate Craidd already has. It skips `.git`, build folders and the contents of `node_modules`.
- **`npm install`:** it watches only `node_modules` itself and its lock file, then reports the folder as created. That single report also refreshes packages updated in place; reporting the lock file does not.
- **Batching:** changes are sent together after 0.15 s of quiet. A 2,000-file branch switch gave correct results in 0.7 s.
- **Limits:** at most 8,192 folders per root (◇). Over that, folders ignored by Git are skipped. If it is still over, or Linux refuses, Craidd falls back to checking timestamps on focus and after a terminal command or build ends, and the chip says so.
- **Lost events:** if the event queue overflows, Craidd rescans timestamps.
- **Sharing:** one watcher per root for the whole app, passing changes to each window's own server.

Known limits: code generated inside `node_modules` (Prisma, for example) and changes made by another machine on a shared folder can still need ↻ Restart. Only the TypeScript adapter uses the watcher at first. It could later settle clangd's open S2-7.

---

## Monaco's built-in TypeScript support

Today Monaco's worker (TypeScript 5.9.3) answers for every `.ts` and `.js` file. Craidd never configures it. It sees only open files, and on 42 of Craidd's own error-free files it showed errors in 37. Left on, it would duplicate every server result.

Monaco registers those features **once**, when the first file of the language opens, so they cannot be switched per file later. Therefore:

- At startup Craidd turns off all of Monaco's own TypeScript and JavaScript features except formatting, which nothing else provides and which runs only on request.
- Craidd registers a **fallback** that calls the same worker, but only for a document that has no server.

| Document state | Who answers | Chip |
|---|---|---|
| Server running | Server only | `typescript`, ready |
| Server starting | Nobody yet, so results do not change source midway | Starting |
| No server, too old, failed or stopped | Monaco, as today: completion, hover, definition, signature help, syntax **and type errors**, from open files | The reason, plus "limited to open files" |
| File in no TypeScript or JavaScript project, or `CRAIDD_LSP=0` | Monaco, as above | None, as today |

When a server takes over a document, its fallback markers are cleared first. The worker starts only on its first request, so a session that never formats or needs the fallback should not pay for it (V-T3). Highlighting other uses of a word falls back to Monaco's plain text match beside a server.

**Fewer false errors in the fallback.** Craidd sets Monaco's JSX and module options, which are simply missing today, and hides errors that only mean "I cannot see that module" (TS2307, 2792, 2875, 2347, 2503, 7016, 2882, 2580, 2582, 2591, 2686). That took the false errors from 37 files to 5, and all six real mistakes in a test file were still reported. A real misspelt import is hidden too; the chip's "limited to open files" covers that.

## Rename and quick fixes

An edit is **unsafe** if it can change a file wrongly, or leave another file broken, without the user seeing it.

| | No server (Monaco) | Server |
|---|---|---|
| **Rename** | **Off.** It misses unopened files, and even a local name can silently rename an object's property | Practical: complete across unopened and unsaved files, in 2–37 ms on Craidd |
| **Quick fixes** | Kept when every edit is in the current file. Others are **hidden**: Monaco writes edits meant for another file into the current one | Practical: complete edits, and no server commands to run |

**Quick fixes for January:** offer the server's fixes whose edits all fall in the current document. They apply as one undo step, after a version check, as completions do today. About 250 lines.

**Rename as a separate slice, after the five features work in the IDE.** About 900 lines, because Craidd has no way to edit many files at once. It needs to:

1. check the new name, since the server accepts invalid ones, and refuse names declared outside the solution;
2. show the affected files and number of edits first, and say that files outside any loaded project are not covered;
3. refuse the whole rename, naming the file, if any target is read-only, outside the solution, reached through an escaping symlink, or unsaved in another linked window;
4. edit open files through Monaco, so undo works and nothing is saved for the user;
5. for unopened files, compare the contents with what was read when the rename was requested, prepare every new file, then replace them, restoring the originals if one fails;
6. tell the user plainly that undo covers open files only, and offer to revert the others.

**Settled while building it:**

- Installed packages and generated output count as files Craidd may not write, so a rename that reaches one is refused.
- A rename asked for at a use of an import is asked again at the declaration, because the server otherwise renames only that file's import.
- A file that exports the name again keeps the old name for its importers. The list says so.

## Linked windows

The registry is already per window, so this needs no new mechanism. Two windows on one project run two servers with separate documents and diagnostics. A parked window keeps its server, closing one stops only its own process tree, and ↻ Restart affects one window. The cost is memory: about 110 MB per window on Craidd's source.

---

## What has to change

**Reused as is:** framing, session states, process supervision, delivery, document sync, both diagnostic routes, routing, launch gate, hover, definition, signature help, chip and Output.

| Shared gap | Change | Size, with tests |
|---|---|---|
| Craidd sends `shutdown` and `exit` with `params: null`. This server refuses both, so each stop would take 2 seconds and end in a kill | Leave `params` out when there are none. This changes what Rust and clangd receive, so recheck both | 20 lines |
| The server registers for configuration changes without asking whether Craidd supports it. Refusing is harmless but logs an error each start | Accept that one registration; still refuse others | 40 |
| `workspace/configuration` returns one section, equal to the init options. This server asks for four: `js/ts`, `typescript`, `javascript`, `editor` | Keep settings apart from init options, keyed by section. Rust and clangd replies must not change by a byte | 100 |
| `workspace/didChangeWatchedFiles` is never sent | The watcher, its focus fallback, and sending | 650 |
| Every completion item from this server carries `data`, so Craidd's safe-accept path would take all of them and offer none with several cursors | Let the adapter say which items need it: here, those with an import or other extra edit | 60 |
| Only `Cargo.toml` edits trigger a project re-check | Ask the adapter about `tsconfig*.json`, `jsconfig.json`, `package.json` and workspace files | 60 |
| `ProjectRef` has no solution root | Add it | 30 |
| **New:** `typescript_adapter.rs`, catalog and discovery | Adapter for both languages | 850 |
| **New:** Monaco switch-off and fallback, extension list | Frontend | 450 |
| **New:** quick fixes within one file | Frontend, plus the request | 250 |
| Wizard template: `vite-env.d.ts` | One file and a test | 10 |

About **2,500 lines**, half of them tests; rename would add about 900. No new crate or npm dependency.

## Provisioning and packaging

| Question | Answer |
|---|---|
| What Craidd ships | Nothing new. `.deb` and `.rpm` contents, size and dependencies are unchanged |
| What the user installs | TypeScript 7, for example with `npm install -g typescript`. This also changes their global `tsc`; a separate folder plus the Preferences path avoids that. Arch's package is still 6.0.3 (**Verified**); other distributions are Unchecked |
| Offline | Works once installed (**Tested**) |
| If Craidd bundled it instead | About 31 MB more unpacked per package, an Apache-2.0 licence and notice to carry, and Craidd owning its updates. It also breaks the working protocol's "No bundling of tools" |

**Recommendation: do not bundle.** The missing-server message must therefore name the exact command and the Preferences setting. Craidd shows the command and never runs it.

---

## Testing

- **Rust, no real server:** version check (6 refused, 7 accepted), launcher resolution, refusal of a path inside the solution, root rules, shared and separate identities, language ids, settings by section, accepted registration, provisional state, a user's `tsc` build step unaffected, and unchanged Rust and clangd replies.
- **Node:** the fallback answers only without a server, takeover clears its markers, every extension is bound, plain completions keep several cursors.
- **Real IDE,** through `tests/ui` on port 1440 and off the live desktop: a scratch copy of Craidd's source, a wizard Tauri project and a plain TypeScript project. All five features in `.ts`, `.tsx`, `.js` and `.jsx`, then Rust and C++ again.

## Verification

The [qualification](results-lsp-stage-4-qualification.md) settled the server questions. These need the adapter and the real IDE:

| # | Question | Feeds |
|---|---|---|
| V-T1 | All five features in the real IDE on the three projects, with memory and time to first result | Acceptance |
| V-T2 | Two linked windows: isolation, closing one, restart, one watcher feeding both | Acceptance |
| V-T3 | No duplicate results in any document state; does Monaco's worker stay unstarted beside a server? | S4-6 |
| V-T4 | The watcher in Craidd: a Git switch in its own terminal, queue overflow, the folder limit, a shared folder | S4-5 |
| V-T5 | Rust and C++ after the shared shutdown and settings changes | No regression |
| V-T6 | First open from a slow disk | Performance claim |

## Not in Stage 4

Bundling or installing TypeScript; quick fixes that touch other files; formatting through the server; Vue, Svelte, Astro, MDX and Angular templates; ESLint; servers from `node_modules`; automatic restart. Rename is slice 2 (S4-7c).

---

## Decisions for the operator

**All settled on 23 December 2026.** Nothing is open.

| # | Decision | Slice |
|---|---|---|
| S4-1 | **TypeScript 7 is the only server for January**, installed by the user. The accepted cost: projects on 5.x that use `baseUrl` see false import errors | 1 |
| S4-2 | Test downloads, as proposed | Done |
| S4-3 | User-installed, not bundled | 1 |
| S4-4 | Never run a project's own server | 1 |
| S4-5 | **Native watcher, with a focus check as backup.** This replaces R-5 | 1 |
| S4-6 | With no server, **keep Monaco's help, type errors included**, with the missing options set and unseen-module errors hidden | 1 |
| S4-7a | **Monaco's rename is off everywhere.** Until slice 2 ships, TypeScript files have no rename | 1 |
| S4-7b | **Server quick fixes within the current file**, and the same limit on Monaco's | 1 |
| S4-7c | **Server-backed rename, in January's scope**, after slice 1 is independently verified | 2 |
| S4-8 | Automatic type downloads off | 1 |
| S4-9 | Experimental, with Rust's on/off treatment | 1 |
| S4-10 | **The wizard writes `src/vite-env.d.ts`**, so new projects start without a false error | 1 |

---

*Last updated: 24 December 2026 (slice 1 accepted, rename built). Author: ShinkuKira21*
*This document is a design.*
