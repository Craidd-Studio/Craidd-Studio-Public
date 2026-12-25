# Rust editor: a `//` comment straight after `;` isn't coloured

**Roadmap track:** Phase 3.x editor reliability.
**Status:** Seen by ShinkuKira21 on the Arch host and in the Fedora VM.
The cause was found in Monaco's Rust rules. **Later, 25 December 2026:**
fixed, together with `/*` and other operators. See
[the fix](../25-12-2026/small-messages-and-comment-colour.md).
**Finding:** Fedora human retest, H0.2 (Rust file), 29 November 2026.
**Baseline:** `18af390` (master). Also seen in the `a7839d6` Fedora package.

## What happens

```rust
fn main() {
    println!("Hello from Rust!");// typing and highlighting bugs
}
```

The comment is drawn like ordinary code, not in the comment colour
(green). With a space, `; // typing and highlighting bugs`, it's green.
The tester confirmed that only the colouring is wrong. The code itself
is valid Rust.

![The comment after `;` drawn as code](evidence/rust-comment-colour-fedora.png)

The screenshot was taken during the Fedora retest. The tester reported the
same thing on the Arch host. No host screenshot was saved.

## Where it happens

| Place | Seen |
| --- | --- |
| Arch host | yes (tester) |
| Fedora VM, `a7839d6` package | yes (tester, screenshot) |
| Other distro lanes | not checked. They use the same editor code, so the result is expected to be the same |

It isn't specific to a distribution, a package or WebKitGTK. The rules
that colour the text run the same everywhere.

## Cause

Craidd doesn't colour Rust itself. `src/lib/languages.ts:108` maps `.rs`
to Monaco's built-in `rust` language, and nothing in `src/` replaces its
rules. rust-analyzer only supplies diagnostics, hovers and completion,
not colours.

Monaco 0.56.0's Rust rules
(`monaco-editor/esm/vs/languages/definitions/rust/rust.js`) check each
position in turn. At the `;`:

1. The comment rule, `//.*$`, doesn't match, because the text there
   starts with `;`.
2. The symbol rule, `[#!%&*+\-./:;<=>@^|_?]+`, matches. It is greedy and
   includes both `;` and `/`, so it takes `;//` as one token. That token
   isn't a known operator, so it gets no colour.
3. The rest of the line, ` typing and highlighting bugs`, is then read
   as ordinary words.

The comment rule never gets the chance to see the `//`. With a space,
the symbol token ends at `;`, and the comment rule matches next.

## Other cases (inferred from the rules, not tested)

The same rule would also break comments after other symbol characters,
for example `x =// note`, `a +// note` or `path::// note`. Commas and
brackets are matched by other rules first, so `,//` and `)//` should be
coloured correctly.

`/*` may be affected too, and that would be worse: in `x;/* note */`,
the symbol rule would take `;/*`, so the block comment wouldn't start.
Nothing here has been checked by eye.

## Options (nothing chosen)

1. **Override the rule in Craidd.** Register a copy of Monaco's Rust rules
   with a symbol rule that stops before `//` and `/*`. This is a small
   change in `monacoSetup.ts`. The copy would then need updating by hand
   when Monaco updates.
2. **Report it upstream** to Monaco and wait for a fix. Nothing changes
   in Craidd until then.
3. **Leave it.** It only affects colour, and only without a space.

Other languages using Monaco's built-in rules may have the same pattern.
They haven't been checked.

## Not tested

- The other symbol cases and `/*` above.
- Other languages (C++, C#, TOML).
- Whether a newer Monaco has already fixed it.

---

*Last updated: Phase 3.x, 29 November 2026. Author(s): ShinkuKira21.*
*This document is a record.*
