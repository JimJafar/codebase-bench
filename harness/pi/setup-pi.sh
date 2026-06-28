#!/usr/bin/env bash
# Build the hermetic Pi agent dir used by run-qa-pi.sh: ONLY the local-model provider + the
# pi-mcp-adapter (for the serena arm) + a Serena mcp.json. None of the user's installed Pi packages.
set -euo pipefail
LIB="${LIB:-/tmp/e0/librarian-refs}"
AG=/tmp/e0/pi-hermetic/agent
rm -rf /tmp/e0/pi-hermetic; mkdir -p "$AG"

cat > "$AG/models.json" <<'JSON'
{ "providers": { "llama-swap (local)": {
  "baseUrl": "http://127.0.0.1:8033/v1", "api": "openai-completions", "apiKey": "llama-swap",
  "models": [ { "id": "Qwen3.6-27B-Q5-MTP-TP", "input": ["text"], "contextWindow": 175000 } ] } } }
JSON

cat > "$AG/settings.json" <<'JSON'
{ "defaultProvider": "llama-swap (local)", "defaultModel": "Qwen3.6-27B-Q5-MTP-TP", "packages": [], "hideThinkingBlock": true }
JSON

# serena MCP for the serena arm (pi-mcp-adapter reads $PI_CODING_AGENT_DIR/mcp.json)
cat > "$AG/mcp.json" <<JSON
{ "mcpServers": { "serena": {
  "command": "uvx",
  "args": ["--from","git+https://github.com/oraios/serena","serena","start-mcp-server","--context","ide","--project","$LIB"] } } }
JSON

echo "installing pi-mcp-adapter into $AG ..."
PI_CODING_AGENT_DIR="$AG" pi install npm:pi-mcp-adapter 2>&1 | tail -2
echo "hermetic pi agent dir ready: $AG (packages: $(python3 -c "import json;print(json.load(open('$AG/settings.json'))['packages'])"))"
