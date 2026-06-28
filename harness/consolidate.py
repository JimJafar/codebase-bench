#!/usr/bin/env python3
# Consolidate every cross-harness Q&A run into one CSV + JSON: scores, token use, context use,
# tool calls, wall time, outcome — pulled from each harness's native artifacts.
#
# Sources per harness:
#   aisdk : qa-score.json, metrics.json (input/cache tokens), usage.json, wall_ms.txt, toolcalls.jsonl
#   oc    : qa-score.json, telemetry.json (peak_ctx/compute/output/reqs), toolcalls.txt, opencode.log (wall)
#   cc    : qa-score.json, telemetry.json, raw.json (duration_ms/ttft_ms/num_turns)
#   pi    : qa-score.json, telemetry.json, toolcalls.txt, events.ndjson (wall from timestamps)
#
# Usage: consolidate.py   (writes harness/all-runs.csv + harness/all-runs.json under repo)
import json, os, glob, csv, re
from datetime import datetime

HARNESS = os.path.dirname(os.path.abspath(__file__))
SOURCES = {
    "aisdk": os.path.join(HARNESS, "aisdk/runs/qa-hard"),
    "opencode": os.path.join(HARNESS, "oc/runs/qa"),
    "cc": os.path.join(HARNESS, "cc/runs/qa"),
    "pi": os.path.join(HARNESS, "pi/runs/qa"),
}
QIDS = ["cur-1", "cur-3", "cur-6", "mcp-5", "persist-1"]
ARMS = ["vanilla", "serena"]

def jload(p):
    try:
        return json.load(open(p))
    except Exception:
        return None

def iso_ms(s):
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000
    except Exception:
        return None

def count_toolcalls(d):
    # oc/pi toolcalls.txt = "  N name" lines; aisdk toolcalls.jsonl = one json per call
    p = os.path.join(d, "toolcalls.txt")
    if os.path.exists(p):
        n = 0
        for l in open(p):
            m = re.match(r"\s*(\d+)\s", l)
            if m:
                n += int(m.group(1))
        return n
    p = os.path.join(d, "toolcalls.jsonl")
    if os.path.exists(p):
        return sum(1 for l in open(p) if l.strip())
    return None

def wall_ms(harness, d):
    if harness == "aisdk":
        p = os.path.join(d, "wall_ms.txt")
        if os.path.exists(p):
            try: return int(float(open(p).read().strip()))
            except Exception: pass
    if harness == "cc":
        r = jload(os.path.join(d, "raw.json")) or {}
        return r.get("duration_ms")
    if harness == "pi":
        # Pi only timestamps the `session` (start) event; use the events file mtime (= run end)
        # minus the session start as a wall-clock proxy.
        p = os.path.join(d, "events.ndjson")
        if os.path.exists(p):
            start = None
            for l in open(p, errors="replace"):
                try:
                    t = json.loads(l).get("timestamp")
                except Exception:
                    t = None
                if t:
                    start = iso_ms(t)
                    break
            if start:
                end = os.path.getmtime(p) * 1000
                return int(end - start)
    if harness == "opencode":
        p = os.path.join(d, "opencode.log")
        if os.path.exists(p):
            ts = re.findall(r"timestamp=([0-9T:.\-]+Z)", open(p, errors="replace").read())
            ms = [iso_ms(x) for x in ts]
            ms = [x for x in ms if x]
            if len(ms) >= 2: return int(ms[-1] - ms[0])
    return None

def tokens(harness, d):
    # context use (peak input+cache), compute (fresh prefill), output
    t = jload(os.path.join(d, "telemetry.json"))
    if t and "peak_ctx" in t:
        return t.get("peak_ctx"), t.get("compute"), t.get("output"), t.get("reqs")
    # aisdk: metrics.json list of {tokens:{input_tokens,cache_tokens,output_tokens}}
    M = jload(os.path.join(d, "metrics.json"))
    if isinstance(M, list) and M:
        try:
            peak = max(e["tokens"]["input_tokens"] + e["tokens"].get("cache_tokens", 0) for e in M)
            comp = sum(e["tokens"]["input_tokens"] for e in M)
            out = sum(e["tokens"].get("output_tokens", 0) for e in M)
            return peak, comp, out, len(M)
        except Exception:
            pass
    return None, None, None, None

rows = []
for harness, root in SOURCES.items():
    for qid in QIDS:
        for arm in ARMS:
            d = os.path.join(root, f"{qid}-{arm}")
            sc = jload(os.path.join(d, "qa-score.json"))
            if not sc:
                continue
            peak, comp, out, reqs = tokens(harness, d)
            meta = ""
            mp = os.path.join(d, "meta.txt")
            if os.path.exists(mp):
                meta = open(mp).read().strip().replace("\n", ";")
            rows.append({
                "harness": harness, "qid": qid, "arm": arm,
                "recall": sc.get("recall"), "precision": sc.get("precision"),
                "cited_required": sc.get("citedRequiredCount"), "required_total": sc.get("requiredTotal"),
                "peak_ctx": peak, "compute_tokens": comp, "output_tokens": out, "model_reqs": reqs,
                "tool_calls": count_toolcalls(d), "wall_ms": wall_ms(harness, d), "meta": meta,
            })

cols = ["harness", "qid", "arm", "recall", "precision", "cited_required", "required_total",
        "peak_ctx", "compute_tokens", "output_tokens", "model_reqs", "tool_calls", "wall_ms", "meta"]
with open(os.path.join(HARNESS, "all-runs.csv"), "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    for r in rows:
        w.writerow(r)
json.dump(rows, open(os.path.join(HARNESS, "all-runs.json"), "w"), indent=1)
print(f"wrote {len(rows)} runs -> harness/all-runs.{{csv,json}}")
# quick sanity: count per harness + any missing wall/tokens
import collections
by = collections.Counter(r["harness"] for r in rows)
miss_w = [f"{r['harness']}/{r['qid']}-{r['arm']}" for r in rows if r["wall_ms"] is None]
miss_t = [f"{r['harness']}/{r['qid']}-{r['arm']}" for r in rows if r["peak_ctx"] is None]
print("per harness:", dict(by))
print("missing wall_ms:", miss_w or "none")
print("missing tokens:", miss_t or "none")
