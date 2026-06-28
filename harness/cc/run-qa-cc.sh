#!/usr/bin/env bash
# Cross-harness comprehension Q&A driver for **Claude Code** headless (`claude -p`).
#
# Hermetic recipe (mirrors the opencode driver):
#   - isolated HOME            -> Jim's ~/.claude (skills/plugins/agents/settings) and ~/.claude.json don't leak
#   - --setting-sources project-> load repo CLAUDE.md only (parity with opencode's AGENTS.md), no user settings
#   - --strict-mcp-config      -> only the serena MCP we pass; ignore any other MCP config
#   - ANTHROPIC_BASE_URL -> llama-swap; ANTHROPIC_MODEL + ANTHROPIC_SMALL_FAST_MODEL pinned to the local model
#   - --permission-mode bypassPermissions -> headless tool use without prompts
# Same corpus question (+ qa-system.txt + path hint) and the SAME score-answer.mjs as the other harnesses.
# Telemetry: llama-swap /api/metrics window (apples-to-apples with opencode/AI SDK), not CC's own usage.
#
# Env knobs: LIB, MODELID, ARMS, QIDS, TIMEOUT
set -uo pipefail
HARNESS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CC="$HARNESS/cc"
OCH="$HARNESS/oc"   # reuse metrics-slice.py
LIB="${LIB:-/tmp/e0/librarian-refs}"
MODELID="${MODELID:-Qwen3.6-27B-Q5-MTP-TP}"
BASEURL="${BASEURL:-http://localhost:8033}"
CORPUS="$HARNESS/qa/corpus-candidates.json"
DICT="$HARNESS/qa/symbol-dict.txt"
SYS="$HARNESS/qa/qa-system.txt"
TIMEOUT="${TIMEOUT:-600}"
OUTROOT="${1:-$CC/runs/qa}"
read -r -a ARMS <<< "${ARMS:-vanilla serena}"
read -r -a QIDS <<< "${QIDS:-cur-1 cur-3 cur-6 mcp-5 persist-1}"

ROOT=/tmp/e0/cc-hermetic
HOME_ISO="$ROOT/home"
mkdir -p "$OUTROOT" "$HOME_ISO/.claude"

# Pre-seed isolated ~/.claude.json: mark onboarding done + trust the workdir (skip -p trust/onboarding gates).
python3 - "$HOME_ISO/.claude.json" "$LIB" <<'PY'
import json, sys
path, lib = sys.argv[1], sys.argv[2]
cfg = {
    "hasCompletedOnboarding": True,
    "bypassPermissionsModeAccepted": True,
    "projects": {lib: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True,
                       "allowedTools": [], "history": []}},
}
open(path, "w").write(json.dumps(cfg, indent=2))
PY

# serena MCP config for the serena arm (stdio uvx, project pinned to the workdir)
SERENA_MCP="$ROOT/serena-mcp.json"
cat > "$SERENA_MCP" <<JSON
{ "mcpServers": { "serena": { "command": "uvx",
  "args": ["--from","git+https://github.com/oraios/serena","serena","start-mcp-server","--context","ide","--project","$LIB"] } } }
JSON

echo "CC-QA arms=${ARMS[*]} | ${#QIDS[@]} questions | model=$MODELID | base=$BASEURL | timeout=${TIMEOUT}s"

run_cc() {  # $1=prompt $2=arm $3=outdir
  local prompt="$1" arm="$2" out="$3"
  local mcp_args=() ; [ "$arm" = "serena" ] && mcp_args=(--mcp-config "$SERENA_MCP" --strict-mcp-config)
  ( cd "$LIB" && \
    HOME="$HOME_ISO" \
    ANTHROPIC_BASE_URL="$BASEURL" ANTHROPIC_API_KEY="sk-local" \
    ANTHROPIC_MODEL="$MODELID" ANTHROPIC_SMALL_FAST_MODEL="$MODELID" \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    timeout "$TIMEOUT" claude -p "$prompt" \
      --output-format json \
      --model "$MODELID" \
      --permission-mode bypassPermissions \
      --setting-sources project \
      "${mcp_args[@]}" ) > "$out/raw.json" 2> "$out/stderr.txt"
}

for qid in "${QIDS[@]}"; do
  qfile="/tmp/e0/cc-q-$qid.txt"
  python3 -c "import json;q=[x for x in json.load(open('$CORPUS'))['questions'] if x['id']=='$qid'][0];open('$qfile','w').write(q['question'])" || { echo "no qid $qid"; continue; }
  PATHHINT='IMPORTANT: The current working directory IS the project root. When you grep, glob, list, or read, use paths RELATIVE to it; never pass an absolute filesystem path or a top-level directory argument.'
  PROMPT="$(printf '%s\n\n%s\n\nQUESTION:\n%s' "$(cat "$SYS")" "$PATHHINT" "$(cat "$qfile")")"
  for arm in "${ARMS[@]}"; do
    out="$OUTROOT/$qid-$arm"; mkdir -p "$out"
    echo "=== $qid $arm ==="
    git -C "$LIB" checkout -q . 2>/dev/null; git -C "$LIB" clean -fdq -e node_modules 2>/dev/null
    since=$(python3 "$OCH/metrics-slice.py" 0 | python3 -c "import sys,json;print(json.load(sys.stdin).get('max_id',0))")
    run_cc "$PROMPT" "$arm" "$out"; rc=$?
    python3 "$OCH/metrics-slice.py" "$since" > "$out/telemetry.json"
    # extract final answer text + tool count from CC json
    python3 - "$out/raw.json" "$out/transcript.txt" "$out/toolcalls.txt" <<'PY'
import json, sys
raw, tpath, tcpath = sys.argv[1], sys.argv[2], sys.argv[3]
try: d = json.load(open(raw))
except Exception: d = {}
text = d.get("result") or d.get("text") or ""
open(tpath, "w").write(text if isinstance(text, str) else json.dumps(text))
# tool calls aren't in single-json result; leave a best-effort count from usage if present
open(tcpath, "w").write(str(d.get("num_turns", "")) + "\n")
PY
    echo "rc=$rc" > "$out/meta.txt"
    node "$HARNESS/qa/score-answer.mjs" --answer "$out/transcript.txt" --qid "$qid" --corpus "$CORPUS" --dict "$DICT" --out "$out" >/dev/null 2>&1 || echo "  (score failed)"
    echo "  -> $(python3 -c "import json;d=json.load(open('$out/qa-score.json'));t=json.load(open('$out/telemetry.json'));print('recall=%s prec=%s cited=%d/%d | peak_ctx=%s compute=%s reqs=%s rc=$rc'%(d['recall'],d['precision'],d['citedRequiredCount'],d['requiredTotal'],t.get('peak_ctx'),t.get('compute'),t.get('reqs')))" 2>/dev/null)"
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
