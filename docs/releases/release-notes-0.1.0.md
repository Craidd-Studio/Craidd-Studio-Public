# Craidd Studio 0.1.0 (pre-release)

> **Draft, not published.** Every **[GAP]** must be filled or removed before
> these notes are used. When pasting them into a GitHub release, leave out this
> box and the two footer lines. Written against commit `ab9cdcd`.

**This is an early Alpha and a pre-release, for testers.** Expect faults. Keep
your work under version control or backed up.

- **Linux on x86_64 only.** There are no Windows, macOS or ARM builds.
- **The packages are not signed.**
- Downloads: a `.deb` and an `.rpm`. The "Source code" archives that GitHub
  adds are not a program download.

**[GAP: human acceptance.]** So far this build has been checked by automated
and scripted tests only. No person has accepted it.

## What it is

Craidd Studio is a solution-first IDE for projects that span languages and
processes. It has language support for Rust, C and C++, and TypeScript and
JavaScript; debugging for Rust, C++, C# and Node.js programs; linked windows;
an integrated terminal; and profiling tools.

**Experimental:** LDI debugging (stepping from C# into a native library),
C# one-thread stepping (it needs a patched `netcoredbg` that the packages do
not include), Unity support and profiling.

## Tested distributions

**[GAP: list only the distributions on which these exact files passed the
install tests, with what was run on each.]**

The packages need WebKitGTK 4.1 and GTK 3. Other distributions are untested.

**[GAP: oldest C library. Test builds needed at most glibc 2.39. Confirm on the
release build.]**

## Tools you install yourself

No compiler, language server, debugger or profiler is included, and Craidd does
not install one. Install what your projects need, then check the paths in
**File → Preferences → Toolchain**. An application started from the desktop
menu may not see a tool that your terminal finds; choose its path there.

| For | Install |
| --- | --- |
| Rust build and run | Rust and Cargo |
| Rust code help | `rust-analyzer`; `rust-src` to browse the standard library |
| C and C++ build | A C++ compiler; CMake, Ninja or Make as your project uses them |
| C and C++ code help | `clangd`. It works best with a `compile_commands.json` (CMake: `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`) |
| Rust and C++ debugging | `lldb-dap` (a versioned name such as `lldb-dap-19` is found) |
| TypeScript and JavaScript code help | TypeScript 7 or later, outside the project: `npm install -g typescript` |
| Node.js debugging | Node.js 22.2 or later |
| C# build and debugging | The .NET SDK and `netcoredbg`. There is no C# code help |
| Tauri projects | Node.js, npm, Rust and Tauri's Linux development packages |
| CPU sampling | Linux `perf`, and permission from the kernel to use it |

## Install

Download your package and `SHA256SUMS` into the same folder, then check the
file before installing:

```bash
sha256sum -c --ignore-missing SHA256SUMS
```

It must report `OK` for your package. This finds a damaged or changed download.
It is not a signature: someone able to replace the file could also replace the
checksum.

| File | SHA-256 |
| --- | --- |
| `craidd-studio_0.1.0_amd64.deb` | **[GAP]** |
| `craidd-studio-0.1.0-1.x86_64.rpm` | **[GAP]** |

Debian, Ubuntu or Linux Mint:

```bash
sudo apt install ./craidd-studio_0.1.0_amd64.deb
```

Fedora:

```bash
sudo dnf install ./craidd-studio-0.1.0-1.x86_64.rpm
```

## Remove

```bash
sudo apt remove craidd-studio
```

```bash
sudo dnf remove craidd-studio
```

Removing the package keeps your projects and these folders:

- `~/.craidd-studio/`: tool choices, recent projects, breakpoints and markers
- `~/.local/share/com.skira21.craidd-studio/`: themes, watch expressions,
  window choices and other web view data

Delete them yourself if you want nothing left.

Upgrading from this version to a later one has not been tested, and neither has
going back. There is no automatic update.

## Before you open a project

**Only open Rust projects you trust.** Opening a Rust file starts
`rust-analyzer`, which runs `cargo check`. That runs the project's own build
scripts before you press Build.

Opening a C or C++ file runs no program from the project. `clangd` may start no
other program at all, not even your compiler, and may change no files but its
own temporary files and its index (`.cache/clangd/index` in the project). Building
a project runs its code.

## Known limits

**Code help and editing**

- There is no C# code help.
- A file outside every project gets no code help, and nothing says why.
- C and C++ headers that only a special compiler knows, such as a cross
  compiler's, can show as missing. Add their folder to the project's `.clangd`.
  CUDA and HIP files set to build for this computer's own GPU show an error;
  name the GPU model instead.
- Projects that choose their own folder for Clang's module cache show errors on
  their modules.
- C and C++ code help needs Linux 6.2 or later with Landlock turned on, and a
  `clangd` that is a program, not a wrapper script.
- With GCC 16 and a CMake project set to C++20, newer C++ features can show false
  errors. `set(CMAKE_CXX_EXTENSIONS OFF)` avoids them.
- Two C++ projects that share one build folder share one `clangd`; "Go to
  Definition" can open the other project's header.
- TypeScript 7 ignores a project's `baseUrl`, so some imports can show as
  missing although the project builds.
- Saving a file with mixed line endings makes them all the same, and removes the
  U+2028 and U+2029 characters. You are not told.
- The file trees do not refresh by themselves.

**Debugging**

- Stepping one thread is offered only with LLDB 23.1.1 or 23.1.7.
- C# debugging has not been tested on this build. A `netcoredbg` outside your
  `PATH` is not found until you choose it in Preferences.
- Attaching to a running Tauri app can stop on the signal `SIGUSR1`.
- TypeScript in a web browser cannot be debugged.
- If the system refuses an attach, the debugger's message can suggest a
  `sysctl` command. It loosens a security setting for the whole computer, so do
  not run it without knowing what it does.

**Profiling**

- Craidd does not change kernel settings. Where your system refuses `perf`,
  CPU sampling does not work.
- A long Unity capture has lost events in testing. The cause is not known.

**Windows and accessibility**

- Closing the last solution with **File → Exit → This Solution** leaves no
  window open. Start Craidd again.
- A file tree row's menu cannot be opened from the keyboard.
- Screen scaling, small screens and screen readers are not qualified.

**[GAP: add what the install tests, the virtual machine retests and human
acceptance find, and remove any limit they show to be fixed.]**

## Problems and questions

Use the [GitHub issues page](https://github.com/Craidd-Studio/Craidd-Studio-Public/issues).
Include your distribution and version, the package you installed, your tool
versions and the steps to repeat the problem. Issues are public: remove private
data from logs, and do not post the details of an unfixed security problem.

Craidd Studio is licensed under
[Apache-2.0](https://github.com/Craidd-Studio/Craidd-Studio-Public/blob/master/LICENSE).
The packages install the notices for the components they include.

---

*Last updated: 25 December 2026. Author(s): ShinkuKira21.*
*This document is a plan.*
