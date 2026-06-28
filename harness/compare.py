#!/usr/bin/env python3
# Cross-harness aggregator: read per-(qid,arm) qa-score.json + telemetry/metrics from one or more
# run directories and print a comparison table (per-question + per-arm means).
#
# Usage: compare.py NAME=DIR [NAME=DIR ...]
#   e.g. compare.py aisdk=harness/aisdk/runs/qa-hard opencode=harness/oc/runs/qa cc=harness/cc/runs/qa
# Telemetry: prefers telemetry.json {peak_ctx,compute}; falls back to AI SDK metrics.json list shape.
import json, os, sys, glob

QIDS = ["cur-1", "cur-3", "cur-6", "mcp-5", "persist-1"]
ARMS = ["vanilla", "serena"]

def peak_from_metrics(d):
    m = os.path.join(d, "telemetry.json")
    if os.path.exists(m):
        t = json.load(open(m)); return t.get("peak_ctx"), t.get("compute")
    m = os.path.join(d, "metrics.json")
    if os.path.exists(m):
        M = json.load(open(m))
        try:
            peak = max((e["tokens"]["input_tokens"] + e["tokens"].get("cache_tokens", 0) for e in M), default=0)
            comp = sum(e["tokens"]["input_tokens"] for e in M)
            return peak, comp
        except Exception:
            return None, None
    return None, None

def load(root):
    out = {}
    for qid in QIDS:
        for arm in ARMS:
            d = os.path.join(root, f"{qid}-{arm}")
            s = os.path.join(d, "qa-score.json")
            if not os.path.exists(s):
                out[(qid, arm)] = None; continue
            sc = json.load(open(s)); peak, comp = peak_from_metrics(d)
            out[(qid, arm)] = {"recall": sc["recall"], "precision": sc["precision"], "peak": peak, "compute": comp}
    return out

harnesses = {}
for a in sys.argv[1:]:
    name, _, root = a.partition("=")
    harnesses[name] = load(root)

def mean(xs):
    xs = [x for x in xs if x is not None]
    return round(sum(xs) / len(xs), 4) if xs else None

print("\n=== RECALL by question (vanilla / serena) ===")
hdr = "qid".ljust(11) + "".join(n.ljust(22) for n in harnesses)
print(hdr)
for qid in QIDS:
    row = qid.ljust(11)
    for n, H in harnesses.items():
        v = H.get((qid, "vanilla")); s = H.get((qid, "serena"))
        vr = v["recall"] if v else "—"; sr = s["recall"] if s else "—"
        row += f"{vr} / {sr}".ljust(22)
    print(row)

print("\n=== MEANS (n={} hard-tail questions) ===".format(len(QIDS)))
print("harness".ljust(12) + "recall_van  recall_ser  Δrecall   prec_van  prec_ser  ctx_van  ctx_ser  ctx_Δ%")
for n, H in harnesses.items():
    rv = mean([H[(q, "vanilla")]["recall"] for q in QIDS if H[(q, "vanilla")]])
    rs = mean([H[(q, "serena")]["recall"] for q in QIDS if H[(q, "serena")]])
    pv = mean([H[(q, "vanilla")]["precision"] for q in QIDS if H[(q, "vanilla")]])
    ps = mean([H[(q, "serena")]["precision"] for q in QIDS if H[(q, "serena")]])
    cv = mean([H[(q, "vanilla")]["peak"] for q in QIDS if H[(q, "vanilla")] and H[(q, "vanilla")]["peak"]])
    cs = mean([H[(q, "serena")]["peak"] for q in QIDS if H[(q, "serena")] and H[(q, "serena")]["peak"]])
    dr = round(rs - rv, 4) if (rv is not None and rs is not None) else None
    dpct = round(100 * (cs - cv) / cv, 1) if (cv and cs) else None
    print(f"{n.ljust(12)}{str(rv).ljust(12)}{str(rs).ljust(12)}{str(dr).ljust(10)}{str(pv).ljust(10)}{str(ps).ljust(10)}{str(cv).ljust(9)}{str(cs).ljust(9)}{dpct}")
print()
