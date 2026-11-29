# Suspected linked-session profiling isolation defect

- Status: Needs reproduction / investigation; not a confirmed implementation defect.
- Reported: 29 November 2026.
- Environment: Fedora Workstation in VirtualBox, Rust CLI, linked CS1 and CS2 sessions, one hidden.
- Related: [red breakpoint isolation](linked-session-breakpoint-isolation.md).

## Observation

The user reports that profiling breakpoints and profiling generally do not appear individual between linked windows, but explicitly notes isolation may already work. No specific cross-session capture or marker leakage has yet been demonstrated. Existing screenshots for the red breakpoint issue are not proof of a profiling defect.

## Documented contract

- [Gold capture](../../feats/profiling/design-gold-capture.md): recording context is tied to session/run generation and provider bindings; multiple views of one context share markers/captures, but independent linked processes may each have their own Solo. Results carry process incarnation and owner session generation.
- [Attached profiling](../../feats/profiling/design-attach-profiling.md): aggregate distinct process contexts with owner labels; two views of one live native process share one capture without double-counting samples. Target process incarnation and linked owner/view identity are part of measurement identity.

## Verification checklist

- Run two instances of the same supported instrumented CLI application; verify distinct process and session identities. Hide CS2 and switch the selected session in CS1.
- Set a Gold Solo or range for CS1 only; verify marker ownership, activation and capture attribution. Verify CS2 can independently own a Solo and different ranges, including on the same source line where supported.
- Verify CPU/RSS, live history, snapshots, capture selection and stop/detach operations target the intended process/session. Use deliberately distinct workloads to detect accidental mixing. Verify unsupported instrumentation is explicitly reported, not mistaken for isolation failure.
- Verify linked aggregate views label distinct owners and do not double-count duplicate views of one process.
- Repeat with both windows visible and after hide/show and restart; distinguish incorrect UI selection/labels from actual collector or marker leakage.

## Evidence and limits

User suspicion only; no independent runtime reproduction or source-level root cause established. Keep separate from the confirmed reported red breakpoint isolation failure until evidence establishes a shared cause. No implementation changes made.
