#!/usr/bin/env bash
# Cross-harness comprehension Q&A driver for **opencode** (vs the AI SDK harness).
#
# Drives the local Qwen through opencode's headless `run`, HERMETICALLY:
#   - isolated HOME  -> none of Jim's ~/.claude / ~/.agents / ~/.opencode skills/plugins leak (true "vanilla")
#   - isolated XDG   -> our own opencode.json (marvin provider -> llama-swap; serena MCP for the serena arm)
#   - --pure         -> no external plugins
# The same corpus question (+ qa-system.txt framing) is scored by the SAME score-answer.mjs as the AI SDK runs,
# so recall/precision are directly comparable across harnesses.
#
# Telemetry parity: peak_ctx / compute / output pulled from llama-swap /api/metrics over the run's id window.
#
# Env knobs: LIB, MODELID, ARMS, QIDS, REPS, TIMEOUT
set -uo pipefail
HARNESS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OC="$HARNESS/oc"
LIB="${LIB:-/tmp/e0/librarian-refs}"
MODELID="${MODELID:-Qwen3.6-27B-Q5-MTP-TP}"
CORPUS="$HARNESS/qa/corpus-candidates.json"
DICT="$HARNESS/qa/symbol-dict.txt"
SYS="$HARNESS/qa/qa-system.txt"
TIMEOUT="${TIMEOUT:-600}"
OUTROOT="${1:-$OC/runs/qa}"
read -r -a ARMS <<< "${ARMS:-vanilla serena}"
# default question set = the prior AI SDK "hard tail" (direct cross-harness comparison)
read -r -a QIDS <<< "${QIDS:-cur-1 cur-3 cur-6 mcp-5 persist-1}"

ROOT=/tmp/e0/oc-hermetic
HOME_ISO="$ROOT/home"
LOG="$ROOT/data/opencode/log/opencode.log"
mkdir -p "$OUTROOT" "$HOME_ISO"

# config dir per arm (built by setup below)
cfg_for() { case "$1" in serena) echo "$ROOT/config-serena";; *) echo "$ROOT/config";; esac; }

echo "OC-QA arms=${ARMS[*]} | ${#QIDS[@]} questions | model=$MODELID | timeout=${TIMEOUT}s"
echo "out=$OUTROOT"

for qid in "${QIDS[@]}"; do
  # extract the question text
  qfile="/tmp/e0/oc-q-$qid.txt"
  python3 -c "import json;q=[x for x in json.load(open('$CORPUS'))['questions'] if x['id']=='$qid'][0];open('$qfile','w').write(q['question'])" || { echo "no qid $qid"; continue; }
  # full prompt = qa-system framing + question (same task spec all harnesses get)
  pfile="/tmp/e0/oc-prompt-$qid.txt"
  # Path guidance neutralises an opencode-specific tool quirk: opencode runs the agent against a
  # project *snapshot*, so an absolute/dir path arg to grep/glob resolves "external" and is auto-rejected
  # in headless run, failing every search. Instructing relative paths keeps tools scoped to cwd (the AI
  # SDK harness's ripgrep had no such quirk). Same line for all arms -> vanilla/serena stay comparable.
  PATHHINT='IMPORTANT: The current working directory IS the project root. When you grep, glob, list, or read, use paths RELATIVE to it; never pass an absolute filesystem path or a top-level directory argument.'
  PROMPT="$(printf '%s\n\n%s\n\nQUESTION:\n%s' "$(cat "$SYS")" "$PATHHINT" "$(cat "$qfile")")"
  for arm in "${ARMS[@]}"; do
    out="$OUTROOT/$qid-$arm"; mkdir -p "$out"
    CFG="$(cfg_for "$arm")"
    echo "=== $qid $arm ==="
    git -C "$LIB" checkout -q . 2>/dev/null; git -C "$LIB" clean -fdq -e node_modules 2>/dev/null
    : > "$LOG" 2>/dev/null || true
    since=$(python3 "$OC/metrics-slice.py" 0 | python3 -c "import sys,json;print(json.load(sys.stdin).get('max_id',0))")
    ( cd "$LIB" && HOME="$HOME_ISO" XDG_CONFIG_HOME="$CFG" XDG_DATA_HOME="$ROOT/data" \
        timeout "$TIMEOUT" opencode run --pure -m "marvin/$MODELID" "$PROMPT" ) \
        > "$out/transcript.txt" 2> "$out/stderr.txt"
    rc=$?
    # telemetry window
    python3 "$OC/metrics-slice.py" "$since" > "$out/telemetry.json"
    # tool-call tally from opencode log (this run only, since we truncated the log)
    grep -oP 'evaluated permission=\K[a-zA-Z0-9_.]+' "$LOG" 2>/dev/null | sort | uniq -c | sort -rn > "$out/toolcalls.txt" || true
    cp "$LOG" "$out/opencode.log" 2>/dev/null || true
    echo "rc=$rc" > "$out/meta.txt"
    # score
    node "$HARNESS/qa/score-answer.mjs" --answer "$out/transcript.txt" --qid "$qid" --corpus "$CORPUS" --dict "$DICT" --out "$out" >/dev/null 2>&1 || echo "  (score failed)"
    echo "  -> $(python3 -c "import json;d=json.load(open('$out/qa-score.json'));t=json.load(open('$out/telemetry.json'));print('recall=%s prec=%s cited=%d/%d | peak_ctx=%s compute=%s reqs=%s rc=$rc'%(d['recall'],d['precision'],d['citedRequiredCount'],d['requiredTotal'],t.get('peak_ctx'),t.get('compute'),t.get('reqs')))" 2>/dev/null)"
  done
done

echo "=== SUMMARY ($OUTROOT) ==="
for qid in "${QIDS[@]}"; do for arm in "${ARMS[@]}"; do
  s="$OUTROOT/$qid-$arm/qa-score.json"; t="$OUTROOT/$qid-$arm/telemetry.json"; tc="$OUTROOT/$qid-$arm/toolcalls.txt"
  [ -f "$s" ] || continue
  python3 -c "
import json,os
d=json.load(open('$s')); t=json.load(open('$t')) if os.path.exists('$t') else {}
tc=0
if os.path.exists('$tc'):
    for l in open('$tc'):
        l=l.strip()
        if l: tc+=int(l.split()[0])
print('%-12s %-8s recall=%-6s prec=%-6s | tools=%-3d peak_ctx=%-6s compute=%-6s'%('$qid','$arm',d['recall'],d['precision'],tc,t.get('peak_ctx','?'),t.get('compute','?')))
"
done; done
