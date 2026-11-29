# Linked session breakpoint isolation failure

- Status: Open — user-observed, violates documented behaviour; root cause unverified.
- Observed: 29 November 2026, approximately 03:27 Europe/London.
- Environment: Fedora Workstation guest in Oracle VirtualBox; Rust CLI application (RustApp), two linked IDE sessions CS1 and CS2. Tested build revision not supplied.
- Evidence: user manual testing and screenshots reviewed by ChatGPT; no independent runtime reproduction.

## Reproduction (reported)

1. Open two linked IDE windows for the same Rust CLI application.
2. Hide CS2, leaving CS1 visible and selected.
3. Set a normal red breakpoint in CS1 at `src/main.rs:2` only; do not set a breakpoint for CS2.
4. Debug both linked sessions and observe the linked-window tray and debug ownership panel. Exact launch control and breakpoint/hide ordering should be confirmed during reproduction.

## Expected

CS1 pauses at its breakpoint. CS2 continues or exits normally unless it has its own breakpoint or another legitimate stop reason. Hiding a window must not change breakpoint ownership. Shared source text does not imply shared breakpoint activation. Two views of the same session may share its markers; different sessions must remain independent.

## Actual

Both CS1 and hidden CS2 are reported as paused (breakpoint), despite the operator reporting no breakpoint was set for CS2. The visible editor is viewing CS1 and shows a red breakpoint at line 2 and a paused call stack at `app::main main.rs:2`. Both entries in Solution Windows · Debug Ownership show paused. The compact tray reports `2 windows · 1 hidden · 1 paused`, while the expanded tray shows both paused; investigate whether the compact count intentionally excludes the selected session before classifying it as a separate defect.

## Design cross-reference

- [Linked session UX](../../feats/linked-windows/design-linked-session-ux.md), Breakpoint menu: normal breakpoint actions target the currently selected session; different sessions using the same file may have independent breakpoint definitions. The acceptance scenarios explicitly cover different breakpoints in two clients.
- [Linked window manager](../../feats/linked-windows/design-linked-window-manager.md): hidden windows retain independent program sessions and breakpoint scopes.
- [Linked solution windows](../../feats/linked-windows/design-linked-solution-windows.md): independently paused clients remain separately controlled.

## Evidence

User supplied `image(20261129-032718).png` and `image(20261129-032758).png` in the reporting conversation. Both visible captures show CS1 selected and CS2 hidden, with both rows marked paused (breakpoint). The operator reports CS2 hit the breakpoint; the captures do not independently show CS2's selected call stack. Original images are not attached to this repository entry.

## Investigation and acceptance

- Inspect persisted breakpoint scopes, session identity, selected-session routing, and per-participant breakpoint filtering at debug launch. In `src-tauri/src/commands/linked_windows.rs`, the linked launch code loads breakpoints from the participant solution path; verify downstream filtering rather than assuming this is the cause.
- Verify actual adapter stop events and process identities for CS1 and CS2 to distinguish activation leakage from incorrect UI state reporting.
- Test visible/visible and visible/hidden sessions, both directions of ownership, different breakpoints in the same file, same-line independent definitions, and two views of the same session.
- Confirm CS2 does not stop at CS1-only breakpoints; CS1-only markers are inactive when viewing CS2; independent Continue/Step remains scoped correctly. Verify behaviour after restart and hide/show.

No implementation changes or runtime tests performed as part of this report.
