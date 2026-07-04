#!/usr/bin/env python3
# Symbol-level pooled analysis (review §4.4) — zero new GPU time, retroactively sharpens
# every table already collected.
#
# Instead of 5 chunky per-question recall means per arm, pool the per-symbol Bernoulli
# trials (~34 per arm on the hard-5) and, where arm and vanilla ran the same question in
# the same session, do a PAIRED per-symbol comparison (McNemar / exact sign test on the
# discordant pairs). Also:
#   - vanilla replicate stability: per-(qid,symbol) hit rate across all committed vanilla
#     runs -> deterministic misses (the mechanical verifier's target set) vs flaky symbols
#   - wall seconds + peak context per arm (peak = main_peak when a metrics split exists,
#     else max(input+cache) — same rule as navmap/analyse-reps.py)
#   - precision replacement candidates: citedDictCount (verbosity) and experimental
#     extraneous-subsystem citations (cited dict symbols with zero occurrences in the
#     question's subsystem file-union in the substrate snapshot)
#
#   python3 harness/qa/analyse-pooled.py [--runs-root harness/aisdk/runs] \
#       [--substrate /path/to/librarian@base_sha] [--focus]
#
# Caveat printed with every paired result: symbols within a question share one transcript,
# so trials are clustered — the qid-level sign test is the conservative companion.
import argparse, json, math, os, re, sys, glob
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
HARD5 = ["cur-1", "cur-3", "cur-6", "mcp-5", "persist-1"]

ap = argparse.ArgumentParser()
ap.add_argument("--runs-root", default=os.path.join(HERE, "..", "aisdk", "runs"))
ap.add_argument("--corpus", default=os.path.join(HERE, "corpus-candidates.json"))
ap.add_argument("--dict", dest="dictfile", default=os.path.join(HERE, "symbol-dict.txt"))
ap.add_argument("--substrate", help="substrate checkout at the runs' base SHA (for --focus)")
ap.add_argument("--focus", action="store_true", help="compute extraneous-subsystem citations (needs --substrate)")
args = ap.parse_args()

corpus = json.load(open(args.corpus))
QSUB = {q["id"]: q["subsystem"] for q in corpus["questions"]}
DICT = [s.strip() for s in open(args.dictfile) if s.strip()]
DSET = set(DICT)

# ---------- collect runs ----------
def load_run(d):
    sc = json.load(open(os.path.join(d, "qa-score.json")))
    r = {"score": sc, "dir": d}
    mfile = os.path.join(d, "metrics.json")
    m = json.load(open(mfile)) if os.path.exists(mfile) else []
    sp_file = os.path.join(d, "metrics-split.json")
    sp = json.load(open(sp_file)) if os.path.exists(sp_file) else {}
    if sp.get("sub_requests", 0) > 0:
        r["peak"] = sp["main_peak"]
    else:
        r["peak"] = max((e["tokens"]["input_tokens"] + e["tokens"].get("cache_tokens", 0) for e in m), default=0)
    w = os.path.join(d, "wall_ms.txt")
    r["wall_s"] = int(open(w).read().strip()) / 1000 if os.path.exists(w) else None
    return r

# runs[set][arm][qid] = run   (rep layers folded into the set name, e.g. qa-offload/rep1)
runs = defaultdict(lambda: defaultdict(dict))
for sc in glob.glob(os.path.join(args.runs_root, "**", "qa-score.json"), recursive=True):
    rel = os.path.relpath(os.path.dirname(sc), args.runs_root)
    parts = rel.split(os.sep)
    leaf = parts[-1]
    qid, arm = leaf.rsplit("-", 1)
    setname = "/".join(parts[:-1])
    runs[setname][arm][qid] = load_run(os.path.dirname(sc))

# ---------- stats helpers ----------
def wilson(k, n, z=1.96):
    if n == 0: return (0, 0, 0)
    p = k / n
    den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den
    hw = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return p, max(0, c - hw), min(1, c + hw)

def binom_two_sided(k, n):
    """exact two-sided sign test: P(X<=min(k,n-k)) + P(X>=max(k,n-k)) under p=.5"""
    if n == 0: return 1.0
    lo = min(k, n - k)
    p = sum(math.comb(n, i) for i in range(0, lo + 1)) / 2 ** n
    p2 = sum(math.comb(n, i) for i in range(n - lo, n + 1)) / 2 ** n
    return min(1.0, p + (p2 if lo != n - lo else 0))

def sym_outcomes(run):
    sc = run["score"]
    out = {}
    for s in sc["citedRequired"]: out[s] = 1
    for s in sc["missed"]: out[s] = 0
    return out

# ---------- 1. pooled per-arm symbol recall + wall/peak ----------
print("=" * 100)
print("1. POOLED SYMBOL-LEVEL RECALL (hits/trials with Wilson 95% CI) + wall/peak per arm")
print("=" * 100)
for setname in sorted(runs):
    arms = runs[setname]
    print(f"\n[{setname}]  qids: {sorted(set(q for a in arms.values() for q in a))}")
    for arm in sorted(arms):
        hits = trials = 0
        walls, peaks, dcnt = [], [], []
        for qid, r in arms[arm].items():
            sc = r["score"]
            hits += sc["citedRequiredCount"]; trials += sc["requiredTotal"]
            if r["wall_s"]: walls.append(r["wall_s"])
            if r["peak"]: peaks.append(r["peak"])
            dcnt.append(sc["citedDictCount"])
        p, lo, hi = wilson(hits, trials)
        wall = f"{sum(walls)/len(walls):6.0f}s" if walls else "     -"
        peak = f"{sum(peaks)/len(peaks)/1000:6.1f}K" if peaks else "     -"
        print(f"  {arm:10} recall {hits:3}/{trials:3} = {p:.3f} [{lo:.3f},{hi:.3f}]   wall~{wall}  peak~{peak}  citedDict~{sum(dcnt)/len(dcnt):5.1f}")

# ---------- 2. paired McNemar vs vanilla ----------
print()
print("=" * 100)
print("2. PAIRED PER-SYMBOL vs VANILLA (same set, same qid) — McNemar discordants + exact sign test")
print("   b = vanilla hit / arm miss   c = vanilla miss / arm hit   (clustered by question; see qid-level)")
print("=" * 100)
PAIRINGS = [(s, s) for s in runs]  # in-set pairings
# forced-verify was graded against the qa-offload/rep1 same-model vanilla (cross-session!)
if "qa-verify" in runs and "qa-offload/rep1" in runs:
    PAIRINGS.append(("qa-verify", "qa-offload/rep1"))

for setname, vsrc in PAIRINGS:
    arms = runs[setname]
    van = runs[vsrc].get("vanilla")
    if not van: continue
    label = setname if setname == vsrc else f"{setname} (vanilla from {vsrc} — CROSS-SESSION)"
    todo = [a for a in sorted(arms) if a != "vanilla"]
    if not todo: continue
    print(f"\n[{label}]")
    for arm in todo:
        b = c = both = neither = 0
        qsign = []  # per-qid recall delta sign
        for qid, r in arms[arm].items():
            if qid not in van: continue
            a_out, v_out = sym_outcomes(r), sym_outcomes(van[qid])
            for s in a_out:
                if s not in v_out: continue
                if v_out[s] and not a_out[s]: b += 1
                elif not v_out[s] and a_out[s]: c += 1
                elif v_out[s]: both += 1
                else: neither += 1
            d = r["score"]["recall"] - van[qid]["score"]["recall"]
            if d: qsign.append(d > 0)
        n = b + c
        p = binom_two_sided(c, n)
        qp = binom_two_sided(sum(qsign), len(qsign))
        drc = f"Δrecall={(c-b)/(b+c+both+neither):+.3f}" if (b+c+both+neither) else ""
        print(f"  {arm:10} vs vanilla: c=+{c} b=-{b} (n_discordant={n})  {drc}  sign-test p={p:.3f}   | qid-level: {sum(qsign)}/{len(qsign)} up, p={qp:.3f}")

# ---------- 3. vanilla replicate stability on the hard-5 ----------
print()
print("=" * 100)
print("3. VANILLA REPLICATE STABILITY per (qid, symbol) across all committed vanilla runs")
print("   deterministic misses = the mechanical verifier's target; flaky = the noise floor's home")
print("=" * 100)
per_sym = defaultdict(list)  # (qid, sym) -> [0/1 per replicate]
reps_per_qid = defaultdict(int)
for setname in sorted(runs):
    van = runs[setname].get("vanilla", {})
    for qid, r in van.items():
        for s, v in sym_outcomes(r).items():
            per_sym[(qid, s)].append(v)
        reps_per_qid[qid] += 1

det_miss, det_hit, flaky = [], [], []
for (qid, s), vs in sorted(per_sym.items()):
    n, k = len(vs), sum(vs)
    if n < 3: continue
    if k == 0: det_miss.append((qid, s, n))
    elif k == n: det_hit.append((qid, s, n))
    else: flaky.append((qid, s, k, n))

nsym = len([1 for vs in per_sym.values() if len(vs) >= 3])
print(f"\nsymbols with >=3 vanilla replicates: {nsym}")
print(f"  deterministic HIT : {len(det_hit)}")
print(f"  deterministic MISS: {len(det_miss)}   <- recall lost to BEHAVIOUR, not noise")
print(f"  flaky             : {len(flaky)}   <- recall lost to NOISE")
if det_miss:
    print("\n  deterministic misses (qid, symbol, n_reps):")
    for qid, s, n in det_miss: print(f"    {qid:12} {s:40} 0/{n}")
if flaky:
    print("\n  flaky symbols (qid, symbol, hits/reps):")
    for qid, s, k, n in flaky: print(f"    {qid:12} {s:40} {k}/{n}")

# recall headroom decomposition on the hard-5
h5 = [x for x in per_sym.items() if x[0][0] in HARD5 and len(x[1]) >= 3]
if h5:
    tot = len(h5)
    dm = sum(1 for (_, vs) in h5 if sum(vs) == 0)
    fl = sum(1 for (_, vs) in h5 if 0 < sum(vs) < len(vs))
    hit = tot - dm - fl
    exp = sum(sum(vs) / len(vs) for (_, vs) in h5) / tot
    print(f"\nhard-5 decomposition over {tot} (qid,symbol) trials: {hit} always-hit, {dm} never-hit, {fl} flaky")
    print(f"hard-5 expected vanilla recall (per-symbol pooled): {exp:.3f}")
    print(f"  -> ceiling if every FLAKY symbol resolved up:   {(hit + fl) / tot:.3f}")
    print(f"  -> ceiling if every NEVER-HIT fixed (verifier): {(hit + dm*0 + fl*exp) / tot + dm/tot:.3f} (i.e. +{dm/tot:.3f})")

# ---------- 4. focus metric (experimental precision replacement) ----------
if args.focus:
    if not args.substrate or not os.path.isdir(args.substrate):
        sys.exit("--focus needs --substrate <dir at base SHA>")
    print()
    print("=" * 100)
    print("4. FOCUS (experimental): cited dict symbols ABSENT from the question's subsystem files")
    print("=" * 100)
    # subsystem -> file union: every file whose path appears in that subsystem's
    # requiredSymbols, plus every file under those files' directories
    subdirs = defaultdict(set)
    for q in corpus["questions"]:
        for s in q["requiredSymbols"]:
            if "@" in s:
                f = s.split("@")[1].split(":")[0]
                subdirs[q["subsystem"]].add(os.path.dirname(f))
    tok = re.compile(r"[A-Za-z0-9_]+")
    sub_syms = {}
    for sub, dirs in subdirs.items():
        toks = set()
        for d in dirs:
            full = os.path.join(args.substrate, d)
            if not os.path.isdir(full): continue
            for fn in os.listdir(full):
                fp = os.path.join(full, fn)
                if os.path.isfile(fp) and fn.endswith((".ts", ".tsx", ".mts", ".js")):
                    toks |= set(tok.findall(open(fp, errors="replace").read()))
        sub_syms[sub] = toks & DSET
        print(f"  [{sub}] union dirs={len(dirs)} dict-symbols present={len(sub_syms[sub])}")
    print()
    for setname in sorted(runs):
        for arm in sorted(runs[setname]):
            rates, counts = [], []
            for qid, r in runs[setname][arm].items():
                tr = os.path.join(r["dir"], "transcript.txt")
                if not os.path.exists(tr) or qid not in QSUB: continue
                toks = set(tok.findall(open(tr, errors="replace").read()))
                cited = toks & DSET
                extran = {s for s in cited if s not in sub_syms[QSUB[qid]]}
                counts.append(len(extran))
                rates.append(len(extran) / len(cited) if cited else 0)
                # sanity: recomputed citedDictCount must match the stored scorer output
                if len(cited) != r["score"]["citedDictCount"]:
                    print(f"    WARNING recount mismatch {setname}/{qid}-{arm}: {len(cited)} != {r['score']['citedDictCount']}")
            if counts:
                print(f"  {setname:24} {arm:10} extraneous-subsystem citations ~{sum(counts)/len(counts):5.1f}/answer  rate={sum(rates)/len(rates):.2f}")
