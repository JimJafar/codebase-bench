#!/usr/bin/env bash
# Find-the-code bug-fix experiment driver: vanilla(bash) vs serena, on the bugged
# the-librarian substrate, graded by a hidden test (SWE-bench style).
set -uo pipefail
HARNESS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="${LIB:-/tmp/e0/lib-bug1}"
SERENA_URL="${SERENA_URL:-http://127.0.0.1:8767/mcp}"
REPS="${REPS:-1}"
TIMEOUT="${TIMEOUT:-1800}"
MAXSTEPS="${MAXSTEPS:-50}"
MAP="${MAP:-$HARNESS/navmap/repo-map.txt}"; PRIME="${PRIME:-$HARNESS/navmap/repo-map-l1.txt}"
TASK="$HARNESS/bugfix/task-resurrection.txt"
HIDDEN="$HARNESS/bugfix/grooming-validate.hidden.test.ts"
TARGET="tests/grooming-validate.test.ts"
FILTER="@librarian/core"
OUTROOT="${1:-$HARNESS/aisdk/runs/bugfix}"
ARMS=("${ARMS_OVERRIDE:-vanilla serena}")
read -r -a ARMS <<< "${ARMS[*]}"

reset_lib() { git -C "$LIB" checkout -q . 2>/dev/null; git -C "$LIB" clean -fdq 2>/dev/null; }  # keeps gitignored node_modules/dist/.serena
BASE=$(git -C "$LIB" rev-parse HEAD)
curl -s -o /dev/null --max-time 5 "$SERENA_URL" || echo "WARN: serena ($SERENA_URL) not responding"
echo "bugfix base=$BASE reps=$REPS arms=${ARMS[*]} timeout=${TIMEOUT}s"
mkdir -p "$OUTROOT"

for arm in "${ARMS[@]}"; do
  for rep in $(seq 1 "$REPS"); do
    out="$OUTROOT/$arm-$rep"
    echo "=== $arm rep $rep -> $out ==="
    reset_lib
    node "$HARNESS/aisdk/run-arm.mjs" --arm "$arm" --workdir "$LIB" \
      --prompt-file "$TASK" --out "$out" --timeout "$TIMEOUT" --max-steps "$MAXSTEPS" \
      --serena-url "$SERENA_URL" --map-file "$MAP" --prime-file "$PRIME" || true
    node "$HARNESS/scorer/score-task.mjs" --workdir "$LIB" --base-sha "$BASE" --filter "$FILTER" \
      --hidden-test "$HIDDEN" --target "$TARGET" --out "$out" || echo "  (grader failed)"
    echo "  -> $(python3 -c "import json;d=json.load(open('$out/score.json'));print('outcome=%s edited=%s build=%s test=%s'%(d['outcome'],d.get('editedSrc'),d.get('buildExit'),d.get('testExit')))" 2>/dev/null)"
  done
done
reset_lib
echo "=== SUMMARY ==="
for arm in "${ARMS[@]}"; do for rep in $(seq 1 "$REPS"); do
  s="$OUTROOT/$arm-$rep/score.json"
  [ -f "$s" ] && echo "$arm-$rep: $(python3 -c "import json;d=json.load(open('$s'));print('%s | edited %s | %s'%(d['outcome'],d.get('editedSrc'),d.get('testSummary','')))" 2>/dev/null)"
done; done
