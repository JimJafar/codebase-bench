#!/usr/bin/env python3
# Summarise llama-swap /api/metrics over requests with id > SINCE_ID.
# peak_ctx = max(input+cache) across requests (real context high-water mark)
# compute  = sum(input_tokens) (fresh prefill work); out = sum(output_tokens); reqs = count
import sys, json, urllib.request
since = int(sys.argv[1]) if len(sys.argv) > 1 else 0
url = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:8033/api/metrics"
try:
    d = json.load(urllib.request.urlopen(url, timeout=5))
except Exception as e:
    print(json.dumps({"error": str(e)})); sys.exit(0)
ms = d.get("metrics", d) if isinstance(d, dict) else d
rows = [m for m in ms if m.get("id", 0) > since and m.get("model")]
peak = max((m["tokens"]["input_tokens"] + m["tokens"].get("cache_tokens", 0) for m in rows), default=0)
compute = sum(m["tokens"]["input_tokens"] for m in rows)
out = sum(m["tokens"]["output_tokens"] for m in rows)
maxid = max((m.get("id", 0) for m in ms), default=since)
print(json.dumps({"peak_ctx": peak, "compute": compute, "output": out, "reqs": len(rows), "max_id": maxid}))
