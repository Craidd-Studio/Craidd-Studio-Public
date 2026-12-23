"""Throwaway watcher prototype: bounded recursive inotify, 150 ms quiet time, one JSON line per batch on stdout."""
import ctypes, json, os, select, struct, sys, time
libc = ctypes.CDLL(None, use_errno=True); root = sys.argv[1]; SKIP = {".git", "node_modules", "target", "dist", "build", ".cache"}; LIMIT = 8192
MASK = 0x8 | 0x40 | 0x80 | 0x100 | 0x200; EXT = (".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"); MARK = {".package-lock.json", ".modules.yaml", ".yarn-state.yml"}
fd = libc.inotify_init1(0o4000); paths = {}; pending = {}; stats = {"events": 0}
def add(d, new=False):
    if len(paths) >= LIMIT: return
    wd = libc.inotify_add_watch(fd, os.fsencode(d), MASK)
    if wd < 0: return
    paths[wd] = d
    try: entries = list(os.scandir(d))
    except OSError: return
    for e in entries:
        if e.name == "node_modules" and e.is_dir(follow_symlinks=False): mark(e.path)
        elif e.is_dir(follow_symlinks=False) and e.name not in SKIP: add(e.path, new)
        elif new and e.name.endswith(EXT): pending[e.path] = 1 # written before the watch was in place
def mark(d):
    wd = libc.inotify_add_watch(fd, os.fsencode(d), MASK)
    if wd >= 0: paths[wd] = d
add(root); print(json.dumps({"ready": len(paths)}), flush=True); last = None
while True:
    ready, _, _ = select.select([fd], [], [], 0.15 if pending else 5)
    if not ready:
        if pending: print(json.dumps({"changes": list(pending.items()), "events": stats["events"], "first": last}), flush=True); pending.clear(); stats["events"] = 0; last = None
        elif os.getppid() == 1: sys.exit()
        continue
    buf = os.read(fd, 1 << 20); i = 0
    while i < len(buf):
        wd, mask, _, n = struct.unpack_from("iIII", buf, i); name = buf[i + 16:i + 16 + n].rstrip(b"\0").decode(); i += 16 + n; stats["events"] += 1
        if mask & 0x4000: pending["OVERFLOW"] = 0; continue
        d = paths.get(wd)
        if not d or not name: continue
        p = os.path.join(d, name); last = last or time.time(); inside = os.path.basename(d) == "node_modules"
        if mask & 0x40000000:
            if name == "node_modules": (mark(p), pending.__setitem__(p, 1)) if mask & 0x180 else pending.__setitem__(p, 3)
            elif not inside and name not in SKIP: (add(p, True) if mask & 0x180 else pending.__setitem__(p, 3))
        elif inside:
            if name in MARK: pending[d] = 1  # packages changed: report the folder as created
        elif name.endswith(EXT): pending[p] = 3 if mask & 0x240 else (1 if mask & 0x100 or pending.get(p) == 1 else 2)
