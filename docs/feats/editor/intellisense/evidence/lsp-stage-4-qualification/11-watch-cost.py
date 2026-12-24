"""Cost of a recursive inotify watch against a timestamp scan. python3 11-watch-cost.py <folder> [skip names...]"""
import ctypes, os, sys, time
libc = ctypes.CDLL(None, use_errno=True); root = sys.argv[1]; skip = set(sys.argv[2:]) | {".git"}
MASK = 0x2 | 0x8 | 0x40 | 0x80 | 0x100 | 0x200 | 0x400  # modify, close_write, moved, create, delete, delete_self
def walk():
    todo = [root]
    while todo:
        d = todo.pop(); yield d
        try:
            with os.scandir(d) as it: todo += [e.path for e in it if e.is_dir(follow_symlinks=False) and e.name not in skip]
        except OSError: pass
def slab(): 
    return 0
for label in ("first", "again"):
    t = time.perf_counter(); dirs = list(walk()); a = time.perf_counter() - t
    fd = libc.inotify_init1(0o4000); t = time.perf_counter(); bad = 0
    for d in dirs: bad += libc.inotify_add_watch(fd, os.fsencode(d), MASK) < 0
    b = time.perf_counter() - t; t = time.perf_counter(); n = 0
    for d in dirs:
        try:
            with os.scandir(d) as it:
                for e in it:
                    if e.name.endswith((".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".json")): e.stat(follow_symlinks=False); n += 1
        except OSError: pass
    c = time.perf_counter() - t; os.close(fd)
    print(f"{label}: {len(dirs)} folders listed in {a*1000:.0f} ms; {len(dirs)-bad} watches added in {b*1000:.0f} ms ({bad} refused); timestamp scan of {n} files {c*1000:.0f} ms")
