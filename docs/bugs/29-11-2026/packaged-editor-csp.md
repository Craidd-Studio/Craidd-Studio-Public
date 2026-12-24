# Packaged editor: no colours, missing line numbers, stacked lines

**Roadmap track:** Phase 3.x editor reliability.
**Status:** Cause confirmed. Option A approved and applied, 29 November 2026.
The embedded build's policy and, since December, its rendering are checked on
the Arch host. The Fedora and Debian packages have not been retested.
**Findings:** Fedora F5 (E1), Debian F1. **Baseline:** `18af390`.

## Where the earlier fix went

At the baseline, [proposal-monaco-csp-styles.md](../../uiux/proposal-monaco-csp-styles.md)
on `master` said "Proposal only". The wording "approved and applied"
(18 October) is only in Codex snapshot `eb7fd45`. Its repair report says
it was "implemented without commit". Only the private ref
`refs/codex/snapshots/22f29f1c…` contains that commit, and no branch
does. Of all local refs, only that one has the setting. The snapshot was
read with `git show`; nothing was taken from it.

## Cause

The configured policy allows inline styles:
`style-src 'self' 'unsafe-inline'`. In builds with an embedded frontend,
Tauri adds a nonce to it. Once a nonce is present, the browser ignores
`'unsafe-inline'`, and two things Monaco relies on are blocked:

| Blocked | Effect |
| --- | --- |
| `style="top:…;height:…"` on each line (`viewLine.js:134`) | Stacked lines, missing line numbers. A nonce cannot allow style attributes |
| `<style>` elements created at runtime (`domStylesheets.js:37`) | No theme or syntax colours |

`tauri dev` sends no policy, so the fault only appears in embedded builds.

**New: our own `index.html` triggers the nonce.** Tauri adds it only when
the HTML contains a `<style>` element (`tauri-utils` 2.9.3
`html.rs:148–157`, `tauri` 2.11.5 `manager/mod.rs`, `replace_csp_nonce`).
Craidd's HTML has had one since `0b9c898` (15 September): the block that
prevents a white flash at startup. Nothing else in this build adds a style
nonce or hash; style hashes are used only by Tauri's isolation pattern,
which Craidd does not use. The snapshot and the proposal do not mention
this trigger.

## How it was confirmed

The real Monaco 0.56.0 was loaded offscreen (Xvfb) in this host's
WebKitGTK 2.54.3, once per policy
([script](evidence/packaged-editor/monaco-csp-check.py)). The page uses
Craidd's policy, with `connect-src` limited to the local test server and a
fixed stand-in nonce. This is not Craidd itself or the UI harness.

| Policy | Lines with zero height | Text colours | Active `<style>` elements | Inline script |
| --- | --- | --- | --- | --- |
| [Current](evidence/packaged-editor/current-policy.png) | **11 of 23** | **1** | **1 of 3** | blocked |
| [Option A](evidence/packaged-editor/option-a.png) | 0 of 22 | 5 | 3 of 3 | blocked |
| [Option B](evidence/packaged-editor/option-b.png) | 0 of 22 | 5 | 2 of 2 | blocked |

The current policy logged 117 style-attribute and 4 style-element
violations. A and B logged none. The render under the current policy
matches the lane screenshots.

The snapshot's recorded runs are supporting evidence only; they were not
re-run here. They captured the nonce in the embedded app's policy. With
option A, the full suite passed three times on X11 and once on Wayland.
Other Wayland runs lost keyboard focus, and the snapshot did not find why.

## Options

| | A: Tauri setting | B: remove the trigger |
| --- | --- | --- |
| Change | `"dangerousDisableAssetCspModification": ["style-src"]` in `tauri.conf.json` | Move the block to a local CSS file and link it from `index.html` |
| CSP string | Unchanged | Unchanged |
| Effective style policy | `'self' 'unsafe-inline'` | The same |
| Script policy | Unchanged | Unchanged |
| If someone adds a `<style>` to the HTML later | Still works | Breaks packaged builds again; needs a guard test |
| Startup colour | Unchanged | Comes from a linked file; needs a white-flash check |
| Tested in an embedded build | Yes, in the snapshot only | No |

**The security trade-off is the same for both.** The configured
`'unsafe-inline'` takes effect. If HTML is injected into the app, it could
add its own CSS, such as misleading overlays. Neither option allows
inline scripts. Never set the option to `true`, which would also turn off
the script protection.

**Recommendation: A.** It is explicit, has been tested in a packaged
build, and a later HTML edit cannot undo it. B avoids a setting named
"dangerous", but the same policy would then depend on an HTML detail.

Allowing only Monaco's styles would mean patching Monaco and adding a
separate rule for its style attributes. This is not proposed.

## Results, 29 November 2026

Checked on the embedded release build (`npm run tauri -- build --no-bundle`)
of `a481e0f`, SHA-256 `b9ee1b63…bd30f`, with WebKitGTK 2.54.3 on this host.

An [`LD_PRELOAD` logger](evidence/packaged-editor/csp-header-log.c) recorded
each `Content-Security-Policy` header the app passed to WebKit. Each build ran
for 12 s on Xvfb with a scratch `HOME`, without WebDriver or the UI harness,
and sent one header: the one for its main page. The control build has the
same source, with the exemption turned off at build time.

| Build | `style-src` sent to WebKit | `script-src` sent to WebKit |
| --- | --- | --- |
| [**Fixed**](evidence/packaged-editor/csp-header-fixed.txt) | `'self' 'unsafe-inline'`, no nonce or hash | `'self'` and 113 script hashes |
| [Control](evidence/packaged-editor/csp-header-control.txt) | `'self' 'unsafe-inline'` **and a nonce** | identical |

- **The control shows the check works:** the logger sees the nonce when Tauri
  adds one. It also confirms the cause in a real embedded build.
- **`script-src` is not loosened:** both builds send the same list
  ([comparison](evidence/packaged-editor/csp-header-compare.py)). It has
  Tauri's script hashes and no `'unsafe-inline'`, `'unsafe-eval'`, wildcard
  or extra host. The other directives match the configured CSP.
- **Limit:** this shows the policy sent to WebKit, not how the editor looks.
  It did not try an injected script in the app.

`tests/contentSecurityPolicy.test.mjs` checks the exemption and the CSP string.

## Results, 24 December 2026

The same fault removed 24-bit colours from the integrated terminal (Mint T4),
because xterm.js also uses `style` attributes. Mint tested `0d04535`, which did
not contain this fix. No further policy change was needed.

`tests/ui/inline-styles.test.mjs` ran on embedded debug builds of `a8700e5`
with WebKitGTK 2.54.5, under X11 and Wayland on a private headless desktop:

| Build | 24-bit text `#ff8000` | 24-bit background `#123456` | `Program.cs` in the editor | Inline script |
| --- | --- | --- | --- | --- |
| With the exemption | `rgb(255, 128, 0)` | `rgb(18, 52, 86)` | 17 lines, none stacked or collapsed, 17 numbers, 6 colours | blocked |
| Exemption turned off (Wayland only) | `rgb(228, 233, 241)`, the default colour | not reached | not reached | not reached |

With the exemption, no other policy violation was reported before the script
check. An installed package was not tested.

## Original plan after approval

1. Apply the chosen option and update the proposal.
2. Add a check to the Node tests. For A: the exemption is exactly
   `["style-src"]` and the CSP string is unchanged. For B: `index.html`
   contains no `<style>`.
3. Build with `npm run tauri build`. Check by eye at cold start: colours,
   every line number, scrolling, switching files, hover, completion and
   dark/light theme. For B, also check for a white flash.

## Not tested

- Keyboard focus on Wayland. The snapshot's Wayland runs lost focus, and
  the cause is unknown.
- The Fedora and Debian packages. Each needs rebuilding from the fix
  commit and retesting in its own lane.

---

*Last updated: Phase 3.x, 24 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
