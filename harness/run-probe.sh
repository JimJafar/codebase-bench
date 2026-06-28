#!/usr/bin/env bash
# E0 probe driver: run vanilla / serena / placebo × N repeats over the rename task,
# serially (single GPU slot), scoring each, leaving a results tree for the GO/NO-GO read.
set -uo pipefail
HARNESS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="${LIB:-/tmp/e0/librarian}"
SERENA_URL="${SERENA_URL:-http://127.0.0.1:8765/mcp}"
REPS="${REPS:-3}"
TIMEOUT="${TIMEOUT:-1200}"
MAXSTEPS="${MAXSTEPS:-40}"
TASK="${TASK:-$HARNESS/task-redactSecrets.txt}"
REFS="${REFS:-$HARNESS/groundtruth/refs/redactSecrets.json}"
OLD="${OLD:-redactSecrets}"; NEW="${NEW:-redactSecrets2}"
SCORER="${SCORER:-$HARNESS/scorer/score.mjs}"
OUTROOT="${1:-$HARNESS/aisdk/runs/probe}"
ARMS=(vanilla serena placebo)

command -v node >/dev/null || { echo "node missing"; exit 1; }
curl -s -o /dev/null --max-time 5 "$SERENA_URL" || echo "WARN: serena ($SERENA_URL) not responding (serena arm will fail)"

reset_lib() { git -C "$LIB" checkout -q . 2>/dev/null; git -C "$LIB" clean -fdq 2>/dev/null; }  # keeps gitignored node_modules/dist/.serena
BASE=$(git -C "$LIB" rev-parse HEAD)
echo "probe base=$BASE reps=$REPS timeout=${TIMEOUT}s arms=${ARMS[*]}"
mkdir -p "$OUTROOT"

for arm in "${ARMS[@]}"; do
  for rep in $(seq 1 "$REPS"); do
    out="$OUTROOT/$arm-$rep"
    echo "=== $arm rep $rep -> $out ==="
    reset_lib
    node "$HARNESS/aisdk/run-arm.mjs" --arm "$arm" --workdir "$LIB" \
      --prompt-file "$TASK" --out "$out" --timeout "$TIMEOUT" --max-steps "$MAXSTEPS" \
      --serena-url "$SERENA_URL" || true
    # score the edited tree (build+typecheck happens inside the scorer), then reset for next run
    node "$SCORER" --workdir "$LIB" --refs "$REFS" \
      --old "$OLD" --new "$NEW" --base-sha "$BASE" --out "$out" || echo "  (scorer failed)"
    echo "  -> $(cat "$out/outcome.txt" 2>/dev/null) | score: $(cat "$out/score.json" 2>/dev/null | tr -d '\n' | cut -c1-200)"
  done
done
reset_lib
echo "=== SUMMARY ==="
for arm in "${ARMS[@]}"; do for rep in $(seq 1 "$REPS"); do
  s="$OUTROOT/$arm-$rep/score.json"
  [ -f "$s" ] && echo "$arm-$rep: $(python3 -c "import json;d=json.load(open('$s'));print('outcome=%s recall=%s precision=%s build=%s tc=%s'%(d.get('outcome'),d.get('recall'),d.get('precision'),d.get('buildExit'),d.get('typecheckExit')))" 2>/dev/null)"
done; done
