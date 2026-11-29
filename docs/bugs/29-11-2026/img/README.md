# Screenshot evidence

User screenshots for [linked session breakpoint isolation](../linked-session-breakpoint-isolation.md), also cited by [profiling isolation](../linked-session-profiling-isolation.md). They were taken before the fix on 29 November 2026 in the Fedora VirtualBox guest.

| File | Time | Shows |
| --- | --- | --- |
| [cs1-breakpoint.png](cs1-breakpoint.png) | 03:27 | CS1 selected and viewing itself, CS2 hidden. The tray and debug ownership panel show both sessions paused (breakpoint). CS1's call stack is at `app::main main.rs:2`. |
| [cs2-breakpoint.png](cs2-breakpoint.png) | 03:31 | CS1's window viewing hidden CS2. The remote preview shows the red marker at `main.rs:2` labelled "Shared breakpoints". CS2's output reports process 20340. The Profiler shows `app · 20340`. |

The originals were renamed from `image(20261129-032718).png` and `image(20261129-032758).png` in the reporting conversation. Neither shows CS2's own selected call stack at the reported moment.

---

*Last updated: 29 November 2026. Author(s): ShinkuKira21.*
*This document is a record.*
