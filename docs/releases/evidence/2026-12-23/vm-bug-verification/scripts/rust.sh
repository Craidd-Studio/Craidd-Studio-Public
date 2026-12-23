. /tmp/claude-1000/s/081719928419/scratchpad/env.sh
export CARGO_TARGET_DIR=$S/target CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0
H=/tmp/claude-1000/s/715946491608/scratchpad/headless.sh
T=$(grep -oE 'unittests src/lib.rs \([^)]*' $S/build.log | sed 's/.*(//' | tail -1); cp "$T" $S/lib-cand
lib(){ # name dir : build lib tests of a mutant, copy binary
  (cd $2/src-tauri && cargo test --lib --no-run) > $S/b-$1.log 2>&1; cp "$(grep -oE 'unittests src/lib.rs \([^)]*' $S/b-$1.log | sed 's/.*(//' | tail -1)" $S/lib-$1; }
# candidate, real lldb-dap
(cd $S/cand/src-tauri && $H $S/lib-cand native_sessions_with_real_lldb --ignored --nocapture > $S/r-cand-engine.log 2>&1) &
(cd $S/cand/src-tauri && $S/lib-cand linked_ --ignored --test-threads=1 > $S/r-cand-linked.log 2>&1) &
# UI mutant app
(cd $S/uimut && npx tauri build --debug --no-bundle > $S/b-uimut.log 2>&1 && cp $S/target/debug/craidd-studio $S/app-mut)
# Rust mutant 1: independent reverts of scope, precedence, ids, message, refusal
D=$S/m1; rm -rf $D; mkdir $D; git -C "$W" archive d254801 | tar -x -C $D; cp -r $S/cand/dist $D/dist
cd $D && python3 - <<'P'
import re
p='src-tauri/src/commands/breakpoints.rs';s=open(p).read()
a='    point.scope == ALL_INSTANCES || instances.iter().any(|id| id == &point.scope)\n';assert a in s
open(p,'w').write(s.replace(a,'    let _ = (point, instances); true\n'))
p='src-tauri/src/commands/debug.rs';s=open(p).read()
for a,b in [(' && message["message"] == "notStopped" && !all_stopped',' && !all_stopped && false'),
 ('Install the debugger, then rescan, or choose its path in File → Preferences → Toolchain.")\n','Install the debugger adapter, then rescan.")\n')]:
    assert a in s,a; s=s.replace(a,b,1)
open(p,'w').write(s)
P
git -C "$W" diff cae342f^ cae342f -- src-tauri/src/commands/solution.rs > $S/id.patch
python3 - "$S/id.patch" <<'P'
import sys
t=open(sys.argv[1]).read(); i=t.index('@@ -544'); open(sys.argv[1],'w').write(t[:i])  # keep the regression test
P
patch -R -p1 < $S/id.patch
lib m1 $D
(cd $D/src-tauri && $S/lib-m1 > $S/r-m1-unit.log 2>&1; $S/lib-m1 linked_isolation_dap --ignored --test-threads=1 > $S/r-m1-linked.log 2>&1) &
# Rust mutant 2: readiness only
D=$S/m2; rm -rf $D; mkdir $D; git -C "$W" archive d254801 | tar -x -C $D; cp -r $S/cand/dist $D/dist
cd $D && sed -i 's/if message\["command"\] == "threads" { announce_native_running(); }//' src-tauri/src/commands/debug.rs && diff -q $D/src-tauri/src/commands/debug.rs $S/cand/src-tauri/src/commands/debug.rs
lib m2 $D
(cd $D/src-tauri && $H $S/lib-m2 native_sessions_with_real_lldb --ignored --nocapture > $S/r-m2-engine.log 2>&1)
wait; echo DONE
