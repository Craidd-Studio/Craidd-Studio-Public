# Breakpoints never stopped in a CMake project with a profile

**Roadmap track:** Wider Linux IDE release gate.
**Status:** Found in the release candidate `c4ca43f` on Linux Mint 22.3, and
older than it. Fixed and tested on the Arch host. Not yet tried in the VMs.

In a C++ project, "+ Add profile" on the Debug configuration makes a profile
named "Profile 1". Debug then ran the program to its end without stopping at a
breakpoint, and without a message.

Craidd passed the profile's name to CMake as `CMAKE_BUILD_TYPE`. CMake accepts
any name, and leaves out the debug information for one it does not know.

A profile's name is now the build type only if it is one of CMake's own four, or
if the project's `CMakeLists.txt` or `.cmake` files mention it as a type, such as
in `CMAKE_CXX_FLAGS_ASAN`. Otherwise the configuration's `--config` decides, and
without that it is Debug.

`tests/ui/new-projects.test.mjs` adds such a profile and debugs in the real IDE.

Still open: Craidd says nothing when a breakpoint cannot be placed.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
