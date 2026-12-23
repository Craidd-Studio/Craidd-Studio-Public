# Shared-folder save fix on Linux Mint, 23 December 2026

**Status:** PASS. The false "Save failed" alert is gone on a real VirtualBox share, and saves that really fail still report it.

CJB job `03e3599e-134f-4a33-aa4d-a1264837e021`. Debian finding F2.

| Item | Value |
| --- | --- |
| Fixed build | `cbd41b2525c929e63ff97e9078cc6b65f89ea31d`, app SHA-256 `2011fc445db1b76f2addec1c23702f004de70a08e174232ce7d9433e78571618` |
| Control | `495670bdd2e13b3b0ff99ad72fcdaa5cfb6689bb`, app SHA-256 `6286da09bde560b123a4dfdcc16ed9d944c9bee9683aa81fc8f8bce624574e6d` |
| Builds | Embedded debug builds (`npm run test:ui:build`), built on the guest's ext4 disk |
| Guest | Linux Mint 22.3, kernel 7.0.0-43, Cinnamon on X11, VirtualBox 7.2.24 |
| Shared folder driver | `vboxsf` from the Ubuntu kernel. No Guest Additions package is installed; the host sees version 6.0.0 r127566 |

## What the share answers

Python `os.fsync` on an open folder, in the guest:

| Folder | Filesystem | Folder `fsync` | File `fsync` |
| --- | --- | --- | --- |
| The scratch folder on the share | `vboxsf` | `EINVAL` | ok |
| `/build` and `/tmp` | `ext4` | ok | ok |

## Results

Scratch C++ project, edited in the editor and saved with Ctrl+S. Writable folders were saved twice.

| Folder | Control `495670b` | Fixed `cbd41b2` |
| --- | --- | --- |
| Share | FAIL: "Save failed: Error: Could not save main.cpp.", though the text is on disk. The tab stays unsaved, and the next save asks about a "newer version on disk" | PASS, twice: no alert, tab clean, text on disk |
| Local disk | Saves cleanly, twice | PASS, twice |
| Share, read-only folder | Error shown, nothing written | PASS: error shown, nothing written, tab stays unsaved |
| Local, read-only folder | Error shown, nothing written | PASS: the same |

No temporary files were left in any folder.

| Control on the share | Fixed on the share |
| --- | --- |
| ![Old](images/old-false-alert.png) | ![Fixed](images/fixed-saved.png) |

**Terminal input (row T3, optional).** `tests/ui/terminal-ibus.test.mjs` with `CRAIDD_TEST_IBUS=1` passes on the fixed build.

## How it was run

[save-share.mjs](scripts/save-share.mjs) drives the real app and records alerts, dialogs, the unsaved count and the file on disk.
[save-seen.mjs](scripts/save-seen.mjs) leaves the real alert in place and photographs the desktop.
Both use the harness in `tests/ui/lib`. The read-only share folder was set to mode 555 on the host. The guest user is not root.

Two earlier runs were discarded: builds were tested at the same time on the same file, and the IBus test overlapped another check. Every result above comes from a run with nothing else in progress.

## Not covered

- An installed package. Only embedded debug builds were used.
- Edits made on the host while a file is open (D-F3).
- Other shared or network filesystems, such as SMB, NFS or virtiofs.

---

*Last updated: Phase 3.y, 23 December 2026. Author(s): ShinkuKira21.*
*This document is a record.*
