#!/usr/bin/env python3
# Parse Pi's `--mode json` NDJSON event stream into (final answer, tool tally).
# Pi emits one JSON object per line: session/agent_start/turn_*/message_start/message_update/
# message_end/tool_execution_start/tool_execution_end/agent_end. The final answer is the text
# content of the LAST assistant message_end; tool calls are tool_execution_start events.
#
# Usage: parse-pi.py <ndjson> <out_transcript.txt> <out_toolcalls.txt>
import json, sys, collections

src, tpath, tcpath = sys.argv[1], sys.argv[2], sys.argv[3]
answers, tools = [], collections.Counter()
for line in open(src, errors="replace"):
    line = line.strip()
    if not line:
        continue
    try:
        e = json.loads(line)
    except Exception:
        continue
    t = e.get("type")
    if t == "message_end":
        m = e.get("message", {})
        if m.get("role") == "assistant":
            txt = "".join(c.get("text", "") for c in m.get("content", []) if c.get("type") == "text")
            if txt.strip():
                answers.append(txt)
    elif t == "tool_execution_start":
        tools[e.get("toolName") or "?"] += 1

open(tpath, "w").write(answers[-1] if answers else "")
with open(tcpath, "w") as f:
    for name, n in tools.most_common():
        f.write(f"{n:>4} {name}\n")
print(json.dumps({"answer_chars": len(answers[-1]) if answers else 0, "tools": dict(tools)}))
