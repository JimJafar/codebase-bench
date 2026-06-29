#!/usr/bin/env bash
# Comprehension Q&A driver: run each corpus question through an arm (read-only),
# score the answer's cited symbols (recall/precision), capture cost.
set -uo pipefail
HARNESS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="${LIB:-/tmp/e0/librarian-refs}"
SERENA_URL="${SERENA_URL:-http://127.0.0.1:8766/mcp}"
CORPUS="$HARNESS/qa/corpus-candidates.json"
DICT="$HARNESS/qa/symbol-dict.txt"
SYS="$HARNESS/qa/qa-system.txt"
MAP="${MAP:-$HARNESS/navmap/repo-map.txt}"        # full detail map: navmap prime + navmap2 map_expand source
PRIME="${PRIME:-$HARNESS/navmap/repo-map-l1.txt}" # level-1 names index: navmap2 prime (ignored by other arms)
TIMEOUT="${TIMEOUT:-600}"
MAXSTEPS="${MAXSTEPS:-30}"
OUTROOT="${1:-$HARNESS/aisdk/runs/qa}"
read -r -a ARMS <<< "${ARMS:-vanilla}"
read -r -a QIDS <<< "${QIDS:-$(python3 -c "import json;print(' '.join(q['id'] for q in json.load(open('$CORPUS'))['questions']))")}"

curl -s -o /dev/null --max-time 5 "$SERENA_URL" || echo "WARN: serena ($SERENA_URL) down"
mkdir -p "$OUTROOT" /tmp/e0/qa-prompts
echo "QA arms=${ARMS[*]} | ${#QIDS[@]} questions | timeout=${TIMEOUT}s"

for qid in "${QIDS[@]}"; do
  pf="/tmp/e0/qa-prompts/$qid.txt"
  python3 -c "import json;q=[x for x in json.load(open('$CORPUS'))['questions'] if x['id']=='$qid'][0];open('$pf','w').write(q['question'])"
  for arm in "${ARMS[@]}"; do
    out="$OUTROOT/$qid-$arm"
    echo "=== $qid $arm ==="
    git -C "$LIB" checkout -q . 2>/dev/null; git -C "$LIB" clean -fdq 2>/dev/null
    node "$HARNESS/aisdk/run-arm.mjs" --arm "$arm" --workdir "$LIB" --prompt-file "$pf" \
      --system "$SYS" --map-file "$MAP" --prime-file "$PRIME" --out "$out" --timeout "$TIMEOUT" --max-steps "$MAXSTEPS" --serena-url "$SERENA_URL" || true
    node "$HARNESS/qa/score-answer.mjs" --answer "$out/transcript.txt" --qid "$qid" --corpus "$CORPUS" --dict "$DICT" --out "$out" >/dev/null 2>&1 || echo "  (score failed)"
    echo "  -> $(python3 -c "import json;d=json.load(open('$out/qa-score.json'));print('recall=%s precision=%s cited=%d/%d'%(d['recall'],d['precision'],d['citedRequiredCount'],d['requiredTotal']))" 2>/dev/null)"
  done
done
echo "=== SUMMARY ==="
for qid in "${QIDS[@]}"; do for arm in "${ARMS[@]}"; do
  s="$OUTROOT/$qid-$arm/qa-score.json"; r="$OUTROOT/$qid-$arm"
  [ -f "$s" ] || continue
  python3 -c "
import json,os,collections
d=json.load(open('$s'))
calls=collections.Counter(json.loads(l)['tool'] for l in open('$r/toolcalls.jsonl') if l.strip()) if os.path.exists('$r/toolcalls.jsonl') else {}
m=json.load(open('$r/metrics.json')) if os.path.exists('$r/metrics.json') else []
peak=max((e['tokens']['input_tokens'] for e in m),default=0)
print('%-12s %-8s recall=%-5s prec=%-5s | toolcalls=%d peak_ctx=%d'%('$qid','$arm',d['recall'],d['precision'],sum(calls.values()),peak))
"
done; done
