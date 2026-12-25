# New projects that did not build or run

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Two faults in the release candidate `ab9cdcd`, fixed and tested on
the Arch host. Not yet tried in the VMs.

| Fault | In the candidate | Now |
| --- | --- | --- |
| A C++ project from the wizard could not be built, run or debugged | `CMake build configuration must use --build <directory>` | Works |
| A C# project could not run where only .NET 11 is installed | The wizard offered .NET 8 to 10; `dotnet run` asked for .NET 10 | .NET 11 is offered, and the installed version is preselected |

## C++

The wizard writes a "Configure" step, `cmake -S . -B build`, before Build. The
build order runner refused every CMake step that did not start with `--build`.
Found on Linux Mint 22.3 with the candidate's package.

Dropping the step from the wizard would not do: Build on its own would then
start `cmake --build build` in a folder that nothing had prepared. The runner
now runs such a step as it is written. Its build folder must still be inside
the solution, and other CMake modes, such as `-P`, are still refused.

## C#

The wizard now asks for the installed .NET SDK, also on a computer where Craidd
has not looked for tools before. If it finds none, or one it does not know, it
preselects .NET 10 as before.

## Why the tests missed it

The template tests read the new files and planned the order, but ran nothing.
`tests/ui/new-projects.test.mjs` now creates each project and presses Build, Run
and Debug in the real IDE, with a fresh project for each action. Not covered:
C# debugging (`netcoredbg` is not installed here), running the web API, and the
Tauri template, which downloads packages.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
