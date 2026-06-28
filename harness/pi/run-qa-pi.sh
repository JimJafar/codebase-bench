#!/usr/bin/env bash
# Cross-harness comprehension Q&A driver for **Pi** (`pi -p --mode json`).
#
# Hermetic recipe: PI_CODING_AGENT_DIR points at an isolated agent dir (built by setup-pi.sh) holding
# ONLY the local-model provider (+ the pi-mcp-adapter package for the serena arm) — none of Jim's 14
# installed packages/skills/rules. Plus per-run flags: --no-skills --no-prompt-templates
# --no-context-files --no-themes --no-session, and --no-extensions for the VANILLA arm.
#
# Arms (same prompt both arms; only the tools differ — mirrors opencode/CC):
#   vanilla : --no-extensions, tools read,bash,grep,find,ls
#   serena  : adapter loaded (no --no-extensions), tools + `mcp` (the pi-mcp-adapter lean proxy that
#             fronts Serena via $PI_CODING_AGENT_DIR/mcp.json). NB: pi-mcp-adapter is a ~200-token
#             single-proxy with on-demand discovery — so the serena arm carries NO upfront tool-def tax
#             (unlike opencode/CC which inject ~20 Serena tool defs). This makes Pi's serena arm a test
#             of "Serena via a context-frugal proxy" — note when comparing context columns.
#
# Same scorer (score-answer.mjs) and telemetry (llama-swap /api/metrics window) as the other harnesses.
# Env knobs: LIB, MODELID, ARMS, QIDS, TIMEOUT
set -uo pipefail
HARNESS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PI="$HARNESS/pi"; OCH="$HARNESS/oc"
LIB="${LIB:-/tmp/e0/librarian-refs}"
MODELID="${MODELID:-Qwen3.6-27B-Q5-MTP-TP}"
PROVIDER="${PROVIDER:-llama-swap (local)}"
CORPUS="$HARNESS/qa/corpus-candidates.json"; DICT="$HARNESS/qa/symbol-dict.txt"; SYS="$HARNESS/qa/qa-system.txt"
TIMEOUT="${TIMEOUT:-600}"
OUTROOT="${1:-$PI/runs/qa}"
read -r -a ARMS <<< "${ARMS:-vanilla serena}"
read -r -a QIDS <<< "${QIDS:-cur-1 cur-3 cur-6 mcp-5 persist-1}"

AG=/tmp/e0/pi-hermetic/agent
[ -f "$AG/models.json" ] || { echo "ERROR: hermetic pi agent dir missing — run harness/pi/setup-pi.sh first"; exit 1; }
mkdir -p "$OUTROOT"
echo "PI-QA arms=${ARMS[*]} | ${#QIDS[@]} questions | model=$MODELID | provider='$PROVIDER' | timeout=${TIMEOUT}s"

for qid in "${QIDS[@]}"; do
  qfile="/tmp/e0/pi-q-$qid.txt"
  python3 -c "import json;q=[x for x in json.load(open('$CORPUS'))['questions'] if x['id']=='$qid'][0];open('$qfile','w').write(q['question'])" || { echo "no qid $qid"; continue; }
  PATHHINT='IMPORTANT: The current working directory IS the project root. When you grep, glob, list, or read, use paths RELATIVE to it; never pass an absolute filesystem path or a top-level directory argument.'
  PROMPT="$(printf '%s\n\n%s\n\nQUESTION:\n%s' "$(cat "$SYS")" "$PATHHINT" "$(cat "$qfile")")"
  for arm in "${ARMS[@]}"; do
    out="$OUTROOT/$qid-$arm"; mkdir -p "$out"
    echo "=== $qid $arm ==="
    git -C "$LIB" checkout -q . 2>/dev/null; git -C "$LIB" clean -fdq -e node_modules 2>/dev/null
    since=$(python3 "$OCH/metrics-slice.py" 0 | python3 -c "import sys,json;print(json.load(sys.stdin).get('max_id',0))")
    ext_flags=(--no-extensions); tools="read,bash,grep,find,ls"
    if [ "$arm" = "serena" ]; then ext_flags=(); tools="read,bash,grep,find,ls,mcp"; fi
    ( cd "$LIB" && PI_CODING_AGENT_DIR="$AG" \
        timeout "$TIMEOUT" pi -p --mode json \
          "${ext_flags[@]}" --no-skills --no-prompt-templates --no-context-files --no-themes --no-session \
          -t "$tools" --provider "$PROVIDER" --model "$MODELID" \
          "$PROMPT" ) > "$out/events.ndjson" 2> "$out/stderr.txt"
    rc=$?
    python3 "$OCH/metrics-slice.py" "$since" > "$out/telemetry.json"
    python3 "$PI/parse-pi.py" "$out/events.ndjson" "$out/transcript.txt" "$out/toolcalls.txt" > "$out/parse.json" 2>/dev/null || true
    echo "rc=$rc" > "$out/meta.txt"
    node "$HARNESS/qa/score-answer.mjs" --answer "$out/transcript.txt" --qid "$qid" --corpus "$CORPUS" --dict "$DICT" --out "$out" >/dev/null 2>&1 || echo "  (score failed)"
    echo "  -> $(python3 -c "import json;d=json.load(open('$out/qa-score.json'));t=json.load(open('$out/telemetry.json'));tc=open('$out/toolcalls.txt').read().strip().replace(chr(10),', ');print('recall=%s prec=%s cited=%d/%d | peak_ctx=%s compute=%s rc=$rc | tools[%s]'%(d['recall'],d['precision'],d['citedRequiredCount'],d['requiredTotal'],t.get('peak_ctx'),t.get('compute'),tc))" 2>/dev/null)"
  done
done

echo "=== SUMMARY ($OUTROOT) ==="
for qid in "${QIDS[@]}"; do for arm in "${ARMS[@]}"; do
  s="$OUTROOT/$qid-$arm/qa-score.json"; t="$OUTROOT/$qid-$arm/telemetry.json"
  [ -f "$s" ] || continue
  python3 -c "
import json,os
d=json.load(open('$s')); t=json.load(open('$t')) if os.path.exists('$t') else {}
print('%-12s %-8s recall=%-6s prec=%-6s | peak_ctx=%-6s compute=%-6s'%('$qid','$arm',d['recall'],d['precision'],t.get('peak_ctx','?'),t.get('compute','?')))
"
done; done
