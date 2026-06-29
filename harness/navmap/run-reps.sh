#!/usr/bin/env bash
# Phase-B reps runner — re-run after the GPU is back (see NAVMAP-RESULTS.md iter 3).
# Health-gates every run (skips hammering a dead model) and cools down between runs to
# avoid re-triggering the TP GPU-falloff that killed the first reps attempt.
#
#   bash harness/navmap/run-reps.sh           # default: 3 reps, vanilla+navmap2+navmap3
#   REPS=3 ARMS="vanilla navmap2" bash harness/navmap/run-reps.sh
set -uo pipefail
HARNESS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB="${LIB:-/tmp/e0/librarian-refs}"
MODEL="${MODEL:-Qwen3.6-27B-Q5-MTP-TP}"
BASE="${BASE:-http://localhost:8033}"
CORPUS="$HARNESS/qa/corpus-candidates.json"; DICT="$HARNESS/qa/symbol-dict.txt"; SYS="$HARNESS/qa/qa-system.txt"
MAP="$HARNESS/navmap/repo-map.txt"; PRIME="$HARNESS/navmap/repo-map-l1.txt"
TIMEOUT="${TIMEOUT:-700}"; MAXSTEPS="${MAXSTEPS:-30}"; COOLDOWN="${COOLDOWN:-15}"; REPS="${REPS:-3}"
read -r -a ARMS <<< "${ARMS:-vanilla navmap2 navmap3}"
read -r -a QIDS <<< "${QIDS:-cur-1 cur-3 cur-6 mcp-5 persist-1}"
OUTROOT="${1:-$HARNESS/aisdk/runs/qa-reps}"

# Health gate: model must answer a trivial prompt, else GPU is likely down (GPU0 falloff).
health() {
  curl -s --max-time 40 "$BASE/v1/chat/completions" -H 'content-type: application/json' \
    -d '{"model":"'"$MODEL"'","messages":[{"role":"user","content":"ok"}],"max_tokens":5,"temperature":0}' \
    2>/dev/null | grep -q '"choices"'
}
echo "Waiting for model $MODEL @ $BASE ..."
for i in $(seq 1 20); do health && { echo "model up"; break; }; echo "  not ready ($i/20) — is GPU0 back? nvidia-smi -L"; sleep 15; done
health || { echo "MODEL DOWN — reset GPU0 / reboot first (sudo nvidia-smi -r -i 0, else reboot). Aborting."; exit 1; }

mkdir -p /tmp/e0/qa-prompts
for rep in $(seq 1 "$REPS"); do
  for qid in "${QIDS[@]}"; do
    pf="/tmp/e0/qa-prompts/$qid.txt"
    python3 -c "import json;q=[x for x in json.load(open('$CORPUS'))['questions'] if x['id']=='$qid'][0];open('$pf','w').write(q['question'])"
    for arm in "${ARMS[@]}"; do
      out="$OUTROOT/rep$rep/$qid-$arm"
      health || { echo "MODEL WENT DOWN at rep$rep $qid $arm — aborting (GPU likely fell off again)."; exit 2; }
      echo "=== rep$rep $qid $arm ==="
      git -C "$LIB" checkout -q . 2>/dev/null; git -C "$LIB" clean -fdq 2>/dev/null
      node "$HARNESS/aisdk/run-arm.mjs" --arm "$arm" --workdir "$LIB" --prompt-file "$pf" \
        --system "$SYS" --map-file "$MAP" --prime-file "$PRIME" --out "$out" \
        --timeout "$TIMEOUT" --max-steps "$MAXSTEPS" --model "$MODEL" --base-url "$BASE/v1" || true
      node "$HARNESS/qa/score-answer.mjs" --answer "$out/transcript.txt" --qid "$qid" --corpus "$CORPUS" --dict "$DICT" --out "$out" >/dev/null 2>&1 \
        && echo "  -> $(python3 -c "import json;d=json.load(open('$out/qa-score.json'));print('recall=%s'%d['recall'])" 2>/dev/null)" || echo "  (score failed)"
      sleep "$COOLDOWN"   # GPU breathing room
    done
  done
done
echo "DONE — analyse with harness/navmap/analyse-reps.py"
