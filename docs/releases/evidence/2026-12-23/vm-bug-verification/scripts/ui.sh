#!/bin/bash
# ui.sh <tag> <app> <script> : one private display per run
. /tmp/claude-1000/s/081719928419/scratchpad/env.sh; export TAG=$1 CRAIDD_UI_APP=$2; cd $S/cand
unset CARGO_TARGET_DIR CARGO_INCREMENTAL CARGO_PROFILE_DEV_DEBUG; export CARGO_NET_OFFLINE=true
timeout 170 /tmp/claude-1000/s/715946491608/scratchpad/headless.sh node $3 > $S/ui-$1-$(basename $3 .mjs).log 2>&1; tail -n 14 $S/ui-$1-$(basename $3 .mjs).log
