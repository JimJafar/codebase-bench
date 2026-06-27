#!/usr/bin/env bash
# Hardened headless opencode runner for the E0 probe.
#
# Hermetic by construction:
#   - fully isolated $HOME + XDG via `env -i` (no global opencode config/plugins/MCP leak)
#   - local provider only (non-local providers disabled in config); verified by metrics delta
#   - default output format (NOT --format json: that hangs in `run` mode on this build)
#   - WORKDIR must live OUTSIDE this build repo (opencode's git-snapshot chokes on a
#     sandbox nested inside a large enclosing worktree). Caller is responsible for that.
#
# Scoring inputs it produces in OUT/:
#   outcome.txt  : completed | empty-patch | timeout | error
#   agent.diff   : `git diff` of TRACKED files (no `git add -A` pollution)
#   metrics.json : llama-swap /api/metrics entries produced during this run (telemetry)
#   transcript.txt / opencode.log : stdout / stderr
#   exit_code.txt, wall_ms.txt, base_sha.txt
#
# Usage:
#   run-opencode.sh --workdir DIR --prompt-file FILE --out DIR
#                   [--config FILE] [--timeout SECS] [--model ID] [--metrics-url URL]
set -uo pipefail

HARNESS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODEL="local/Qwen3.6-27B-Q5-MTP-TP"
TIMEOUT=900
CONFIG="$HARNESS_DIR/opencode-config.json"
METRICS_URL="http://localhost:8033/api/metrics"
WORKDIR=""; PROMPT_FILE=""; OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --workdir) WORKDIR="$2"; shift 2;;
    --prompt-file) PROMPT_FILE="$2"; shift 2;;
    --out) OUT="$2"; shift 2;;
    --config) CONFIG="$2"; shift 2;;
    --timeout) TIMEOUT="$2"; shift 2;;
    --model) MODEL="$2"; shift 2;;
    --metrics-url) METRICS_URL="$2"; shift 2;;
    *) echo "unknown arg: $1" >&2; exit 64;;
  esac
done
[ -n "$WORKDIR" ] && [ -n "$PROMPT_FILE" ] && [ -n "$OUT" ] || { echo "missing required args" >&2; exit 64; }
[ -d "$WORKDIR/.git" ] || { echo "workdir is not a git repo: $WORKDIR" >&2; exit 64; }
case "$(realpath "$WORKDIR")" in
  "$(realpath "$HARNESS_DIR/..")"/*) echo "REFUSING: workdir is nested inside the build repo (opencode git-snapshot will hang). Put it outside, e.g. /tmp/e0." >&2; exit 64;;
esac
mkdir -p "$OUT"

# --- Build an isolated HOME from the canonical config (idempotent). ---
ISO="$OUT/home"
rm -rf "$ISO"; mkdir -p "$ISO/.config/opencode" "$ISO/.local/share" "$ISO/.cache"
cp "$CONFIG" "$ISO/.config/opencode/opencode.json"

PROMPT="$(cat "$PROMPT_FILE")"
BASE_SHA="$(git -C "$WORKDIR" rev-parse HEAD)"; echo "$BASE_SHA" > "$OUT/base_sha.txt"

# Snapshot telemetry index before the run so we can slice exactly this run's requests.
M_BEFORE=$(curl -s "$METRICS_URL" | python3 -c "import sys,json;print(len(json.load(sys.stdin)))" 2>/dev/null || echo 0)

START=$(date +%s%N)
env -i PATH="$PATH" HOME="$ISO" \
    XDG_CONFIG_HOME="$ISO/.config" XDG_DATA_HOME="$ISO/.local/share" XDG_CACHE_HOME="$ISO/.cache" \
  timeout --kill-after=15s --signal=TERM "${TIMEOUT}s" \
    opencode run --pure --print-logs --log-level WARN \
      --model "$MODEL" \
      --dangerously-skip-permissions \
      --dir "$WORKDIR" \
      "$PROMPT" \
  > "$OUT/transcript.txt" 2> "$OUT/opencode.log"
RC=$?
END=$(date +%s%N)
echo "$RC" > "$OUT/exit_code.txt"
echo "$(( (END - START) / 1000000 ))" > "$OUT/wall_ms.txt"

# Slice telemetry produced during this run.
curl -s "$METRICS_URL" | python3 -c "import sys,json;d=json.load(sys.stdin);print(json.dumps(d[$M_BEFORE:]))" > "$OUT/metrics.json" 2>/dev/null || echo '[]' > "$OUT/metrics.json"

# Capture exactly the agent's edits to TRACKED files.
git -C "$WORKDIR" diff > "$OUT/agent.diff"
DIFF_BYTES=$(wc -c < "$OUT/agent.diff")

if [ "$RC" -eq 124 ] || [ "$RC" -eq 137 ]; then OUTCOME="timeout"
elif [ "$RC" -ne 0 ]; then OUTCOME="error"
elif [ "$DIFF_BYTES" -eq 0 ]; then OUTCOME="empty-patch"
else OUTCOME="completed"; fi
echo "$OUTCOME" > "$OUT/outcome.txt"
echo "outcome=$OUTCOME rc=$RC diff_bytes=$DIFF_BYTES wall_ms=$(cat "$OUT/wall_ms.txt")"
