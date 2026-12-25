# Release assessments

Current internal candidate: [17 November integration record](evidence/2026-11-17/prerelease-integration.json)
and [Phase 3 / 3.x / 3.5 handoff](../handoffs/handoff-phase-3-prerelease-integration.md).
The integrated source was merged into local `master` and pushed to public
`master` at `c60efe7`. Binary distribution is still unqualified: the current
local Debian package is a debug/internal-test artifact, and human acceptance,
optimized performance and clean-machine installation remain open.

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Updated 23 December 2026. Public source alpha; no public binary-release sign-off.

- [January 2027 readiness](january-2027-readiness.md): what was merged,
  checks, blockers and outstanding jobs. **Not ready.**
- [Shipping policy for GitHub Releases](policy-shipping.md): formats,
  platforms, versioning, provenance, checksums, install tests, approval and
  rollback. Draft, with the operator's shipping choices recorded.
- [0.1.0 release notes](release-notes-0.1.0.md): draft with marked gaps, not
  published.
- [Building the release packages](build-release.md): the clean Mint VM, the
  pinned tool versions and the commands.
- [23 October readiness assessment](public-release-readiness-2026-10-23.md):
  exact source/build boundaries, fresh checks, retained failures and the
  ordered work still required for release.
- [Public-release quality gates](../uiux/public-release-quality-gates.md):
  source, desktop and human evidence; first-use, debugger, profiler,
  accessibility, performance, recovery and packaging tasks.
- [Metric inspection concept refinement](../feats/profiling/design-metric-inspection-editor.md):
  accepted visual direction, corrected semantics and interaction/responsive
  states; the analysis UI is now integrated, while human acceptance remains open.

Read each assessment's revision, machine, workload and display before reusing a
PASS. These records do not synchronize branches or publish a release. Historical
roadmaps and UI sweep results keep their original scope.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
