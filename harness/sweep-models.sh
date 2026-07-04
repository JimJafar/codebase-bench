#!/usr/bin/env bash
# Model-generality sweep (review §4.1): do OTHER local models satisfice like Qwen3.6-27B,
# and does any of them actually verify? Doubles as the teacher audition for the post-training
# plan (review §5.1): if a local model emits real gap-verdicts in the verifier seat, it can
# generate training trajectories locally.
#
# Design: MODELS × ARMS(vanilla, verify) × QIDS, batched by model (one llama-swap load each),
# health-gated before every run (GPU0-falloff lesson), cooldown between runs, cheapest
# question (cur-3) first per model as a built-in smoke test. Same substrate, prompts, scorer
# as every other phase. Per-session re-basing: the 27B runs FIRST as the same-session baseline.
#
#   bash harness/sweep-models.sh                       # full sweep
#   MODELS="qwen3.5-122B-IQ3-MTP" bash harness/sweep-models.sh   # subset
set -uo pipefail
HARNESS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE="${BASE:-http://localhost:8033}"
LIB="${LIB:-/tmp/e0/librarian-refs}"
CORPUS="$HARNESS/qa/corpus-candidates.json"
DICT="$HARNESS/qa/symbol-dict.txt"
SYS="$HARNESS/qa/qa-system.txt"
OUTROOT="${1:-$HARNESS/aisdk/runs/model-sweep}"
COOLDOWN="${COOLDOWN:-20}"
read -r -a QIDS <<< "${QIDS:-cur-3 mcp-5 persist-1 cur-6 cur-1}"   # cheap->expensive
read -r -a ARMS <<< "${ARMS:-vanilla verify}"
# Baseline first (same-session re-base), then the teacher audition, then the rest.
read -r -a MODELS <<< "${MODELS:-Qwen3.6-27B-Q5-MTP-TP qwen3.5-122B-IQ3-MTP gemma-4-31B-Q4-MTP qwen3.6-35B-Q4 qwen3-coder-next-Q4}"

timeout_for() { case "$1" in qwen3.5-122B*) echo 2400;; *) echo "${TIMEOUT_OVERRIDE:-900}";; esac; }

health() {  # forces the swap to $1 and waits for it to answer
  curl -s --max-time 60 "$BASE/v1/chat/completions" -H 'content-type: application/json' \
    -d '{"model":"'"$1"'","messages":[{"role":"user","content":"ok"}],"max_tokens":5,"temperature":0}' \
    2>/dev/null | grep -q '"choices"'
}
wait_model() {
  local m="$1"
  echo "--- loading $m ---"
  for i in $(seq 1 25); do health "$m" && { echo "  $m up"; return 0; }; echo "  not ready ($i/25)"; sleep 15; done
  return 1
}

mkdir -p "$OUTROOT" /tmp/e0/qa-prompts
echo "SWEEP models=${MODELS[*]} | arms=${ARMS[*]} | ${#QIDS[@]} questions | out=$OUTROOT"

for model in "${MODELS[@]}"; do
  short="${model%%-Q*}"; short="${short//./}"; short="${short,,}"   # e.g. qwen36-27b
  TIMEOUT="$(timeout_for "$model")"
  wait_model "$model" || { echo "MODEL $model NEVER CAME UP — skipping (GPU down? check nvidia-smi)"; continue; }
  for qid in "${QIDS[@]}"; do
    pf="/tmp/e0/qa-prompts/$qid.txt"
    python3 -c "import json;q=[x for x in json.load(open('$CORPUS'))['questions'] if x['id']=='$qid'][0];open('$pf','w').write(q['question'])"
    for arm in "${ARMS[@]}"; do
      out="$OUTROOT/$short/$qid-$arm"
      [ -f "$out/qa-score.json" ] && { echo "=== $short $qid $arm (done, skip) ==="; continue; }
      health "$model" || { echo "MODEL WENT DOWN at $short $qid $arm — aborting sweep (GPU falloff?)."; exit 2; }
      echo "=== $short $qid $arm (timeout ${TIMEOUT}s) ==="
      git -C "$LIB" checkout -q . 2>/dev/null; git -C "$LIB" clean -fdq -e node_modules 2>/dev/null
      node "$HARNESS/aisdk/run-arm.mjs" --arm "$arm" --model "$model" --workdir "$LIB" \
        --prompt-file "$pf" --system "$SYS" --out "$out" --timeout "$TIMEOUT" || true
      node "$HARNESS/qa/score-answer.mjs" --answer "$out/transcript.txt" --qid "$qid" \
        --corpus "$CORPUS" --dict "$DICT" --out "$out" >/dev/null 2>&1 || echo "  (score failed)"
      echo "  -> $(python3 -c "import json;d=json.load(open('$out/qa-score.json'));print('recall=%s cited=%d/%d'%(d['recall'],d['citedRequiredCount'],d['requiredTotal']))" 2>/dev/null)"
      sleep "$COOLDOWN"
    done
  done
done

echo ""
echo "=== SWEEP SUMMARY ==="
python3 - "$OUTROOT" <<'PY'
import json, os, re, sys, glob
root = sys.argv[1]
rows = {}
for sc in glob.glob(f"{root}/*/*/qa-score.json"):
    parts = sc.split(os.sep); short, qarm = parts[-3], parts[-2]
    qid, arm = qarm.rsplit("-", 1)
    d = json.load(open(sc))
    rows.setdefault(short, {}).setdefault(arm, {})[qid] = d["recall"]
print(f"{'model':<16} {'arm':<8} {'mean':<7} per-question")
for short, arms in rows.items():
    for arm, qs in arms.items():
        vals = list(qs.values())
        mean = sum(vals)/len(vals) if vals else 0
        print(f"{short:<16} {arm:<8} {mean:<7.3f} " + " ".join(f"{q}={r}" for q, r in sorted(qs.items())))
# Rubber-stamp acid test: any gap-verdicts in verify phases?
print("\n=== ACID TEST: gap-verdicts emitted by the verifier phase (0 = rubber-stamp, like 27B) ===")
for short in rows:
    n_conf = n_gap = 0
    for f in glob.glob(f"{root}/{short}/*-verify/phase3-verify*.txt"):
        t = open(f, errors="replace").read()
        n_conf += len(re.findall(r"\bCONFIRMED\b", t))
        n_gap  += len(re.findall(r"\b(INCOMPLETE|WRONG|MISSING)\b", t))
    print(f"{short:<16} CONFIRMED={n_conf}  GAP-VERDICTS={n_gap}")
PY
