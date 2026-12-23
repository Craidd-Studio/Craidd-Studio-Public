# usage: mutjs.sh <commit> <tests> -- <paths...> : reverse a commit's product hunks in a fresh copy, run tests
S=/tmp/claude-1000/s/081719928419/scratchpad; c=$1; t=$2; shift 3
rm -rf $S/mut; mkdir -p $S/mut; git archive d254801 | tar -x -C $S/mut; ln -s $S/cand/node_modules $S/mut/node_modules
git diff $c^ $c -- "$@" > $S/m.patch
cd $S/mut && git init -q . && patch -R -p1 --no-backup-if-mismatch < $S/m.patch || echo "PATCH PROBLEM"
node --test $(for x in $t; do echo tests/$x.test.mjs; done) > $S/mut-$c.log 2>&1; echo "== $c exit $?"; grep -E '^✖|^ℹ (pass|fail)|AssertionError' $S/mut-$c.log | sort -u | head -12
