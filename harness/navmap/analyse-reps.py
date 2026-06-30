#!/usr/bin/env python3
# Aggregate Phase-B reps: per-question and overall mean +/- sd of recall and the CORRECTED
# context metric peak = max(input + cache) (input-only under-reports cached-map arms).
#   python3 harness/navmap/analyse-reps.py [runs/qa-reps]
import json, os, sys, statistics as st

base = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "aisdk", "runs", "qa-reps")
reps = sorted(d for d in os.listdir(base) if d.startswith("rep")) if os.path.isdir(base) else []
qids = ["cur-1", "cur-3", "cur-6", "mcp-5", "persist-1"]
arms = ["vanilla", "navmap", "navmap2", "navmap3", "navmap3x"]

def stats(d):
    m = json.load(open(d + "/metrics.json")) if os.path.exists(d + "/metrics.json") else []
    # For navmap3 the sub-agent's requests share the metrics stream; metrics-split.json
    # separates them. The comparable context metric is the MAIN-loop peak (the offload's
    # whole point is keeping the main loop lean), so prefer it when present. Without a
    # split (other arms / pre-split runs) fall back to the whole-slice peak.
    sp = json.load(open(d + "/metrics-split.json")) if os.path.exists(d + "/metrics-split.json") else {}
    if sp.get("sub_requests", 0) > 0:
        peak = sp["main_peak"]
        comp = sp["main_compute"]      # fresh prefill the main loop pays
    else:
        peak = max((e["tokens"]["input_tokens"] + e["tokens"].get("cache_tokens", 0) for e in m), default=0)
        comp = sum(e["tokens"]["input_tokens"] for e in m)
    sc = json.load(open(d + "/qa-score.json")) if os.path.exists(d + "/qa-score.json") else {"recall": 0}
    ok = os.path.exists(d + "/outcome.txt") and "error" not in open(d + "/outcome.txt").read()
    return sc["recall"], peak, comp, ok

def msd(xs): return (st.mean(xs), st.pstdev(xs)) if xs else (0, 0)

print(f"reps found: {reps or 'NONE — run run-reps.sh first'}\n")
present = [a for a in arms if any(os.path.isdir(f"{base}/{r}/{q}-{a}") for r in reps for q in qids)]
allr = {a: [] for a in present}; allp = {a: [] for a in present}
for q in qids:
    cells = []
    for a in present:
        rs = []; ps = []
        for r in reps:
            d = f"{base}/{r}/{q}-{a}"
            if os.path.isdir(d):
                rec, peak, comp, ok = stats(d)
                if ok: rs.append(rec); ps.append(peak); allr[a].append(rec); allp[a].append(peak)
        rm, rsd = msd(rs); pm, psd = msd(ps)
        cells.append(f"{a}: r={rm:.3f}±{rsd:.3f} peak={pm:.0f}±{psd:.0f} (n={len(rs)})")
    print(f"{q:10} " + " | ".join(cells))
print("\nOVERALL:")
for a in present:
    rm, rsd = msd(allr[a]); pm, psd = msd(allp[a])
    print(f"  {a:9} recall={rm:.3f}±{rsd:.3f}  peak={pm:.0f}±{psd:.0f}  (n={len(allr[a])})")
