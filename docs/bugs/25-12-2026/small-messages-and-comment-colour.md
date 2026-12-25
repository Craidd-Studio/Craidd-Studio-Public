# Small messages and the Rust comment colour

**Roadmap track:** Phase 3.x debugger setup and editor reliability.
**Status:** Four faults from the
[VM bug check](../../releases/evidence/2026-12-23/vm-bug-verification/README.md),
each reproduced on master `6078b09` in the real IDE, fixed and tested on the
Arch host. Not run in the VMs.

| Fault | On master | Now |
| --- | --- | --- |
| U-F22: a refused attach gives no reason | `attach: request failed` | `attach: The current value of ptrace_scope is 1, which can cause ptrace to fail…` |
| D-F4: the missing-tools banner changes order | Different orders in five windows | One order, by the languages of the solution, so "Inspect tools" opens the same tool |
| D-F5: internal IDs in messages | `No language_server tool found for rust` | `No language server was found for Rust` |
| L4: a Rust `//` straight after `;` is not coloured | The colour of code | The colour of a comment |

## A refused attach

LLDB did explain itself, in a part of its answer that Craidd did not read.
Craidd now shows that part for every refused request. The advice to run
`sudo sysctl` in the message above is LLDB's own.

For a debugger that gives no reason of this kind, Craidd adds the likely cause
from what the system says: another debugger that already traces the program
(`TracerPid`), or the value of `kernel.yama.ptrace_scope`. If neither explains
the refusal, it adds nothing. This part has only a unit test: `netcoredbg` is
not installed here, and changing the setting needs an administrator.

## Internal IDs

Tools and languages have names for people in the messages about missing and
selected tools, in the language-server tooltip, and in the errors about two
projects in one folder. "Unsupported role" and "Unsupported language" keep the
ID: only a fault in Craidd itself can cause them.

## The comment colour

Monaco's Rust rules read `;//` as one long operator. Craidd now changes that one
rule, so that an operator ends where `//` or `/*` begins. It is changed in
Monaco's own rules, not in a copy, so the rest still follows Monaco's updates.

## Tests

`tests/ui/messages.test.mjs`, in the real IDE; every part was seen to fail on
master. Unit tests: `a_refused_attach_says_why` and
`messages_call_every_tool_and_language_by_its_name_and_not_by_an_id`.

---

*Last updated: Phase 3.y, 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
