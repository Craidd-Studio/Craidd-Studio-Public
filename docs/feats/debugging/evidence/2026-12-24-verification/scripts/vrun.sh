#!/bin/bash
# vrun.sh <test file> <log name>: run one of the verification scripts in the disposable clone.
S=/tmp/claude-1000/s/450038227313/scratchpad
. $S/env.sh
export TMPDIR=$S/tmp CARGO_TARGET_DIR=$S/target CARGO_BUILD_JOBS=8 CARGO_INCREMENTAL=0 CARGO_NET_OFFLINE=true SHOTS=$S/v/screenshots CRAIDD_UI_APP=${APP_BIN:-$S/app-d54}
D=docs/feats/debugging/evidence/2026-12-24-verification/scripts
mkdir -p $S/b/$D && cp $S/v/scripts/*.mjs $S/b/$D/
cd $S/b
f=$1; l=$2; shift 2
node --test --test-concurrency=1 "$@" $D/$f > $S/v/logs/$l.log 2>&1
echo exit $?
grep -aE '^\s*(✔|✖|﹣)|^ℹ (pass|fail)|^# |Error \[|Error:|AssertionError' $S/v/logs/$l.log | cut -c1-600
