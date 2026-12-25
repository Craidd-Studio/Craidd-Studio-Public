# Debug refused a Rust argument and silently ignored a profile

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Found in the release candidate `c4ca43f` on Linux Mint 22.3. Fixed
and tested on the Arch host. Not yet tried in the VMs.

## A Rust program argument worked with Run but not with Debug

A profile argument such as `two words` stopped Debug with
`error: unexpected argument 'two words'`. `cargo run` hands a bare argument to
the program, but Debug builds with `cargo build`, which has none to hand it to.
Debug now splits the arguments as `cargo run` does: the program's own start after
`--`, or at the first one that is neither an option nor an option's value.

## Debug ignored the profile shown in the toolbar

The toolbar shows the profiles of the selected configuration. Debug may start
another one, with its own profiles. The program then ran without the arguments and
variables of the profile shown, and nothing said so. The output now names the
profile, the configuration it belongs to, and where to add it. Profiles still
belong to one configuration.

`tests/ui/new-projects.test.mjs` tests both in the app.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
