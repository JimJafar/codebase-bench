# Queued for Marvin (written 2026-07-04 on guybrush, GPU work blocked on the mobo swap)

Everything below is ready to run; the code paths that don't need a model are already
validated offline (see `qa/pooled-analysis.md` and `qa/mechanical-verifier.md`).

## 1. Resume the model-generality sweep (review §4.1) — highest priority, unchanged

7/50 runs banked; the driver skips completed runs, so just rerun:

```bash
bash harness/sweep-models.sh
```

GPU0 bus-falloff killed cur-6-verify last time — the health gate will catch a recurrence.
The 122B block doubles as the teacher audition for the post-training plan (§5.1).

## 2. NEW — verify-mech E1: does a mechanically-grounded gap list close the enumeration gaps?

The `verify-mech` arm (run-arm.mjs) = decompose → draft (re-driven if empty) → **mechanical
verifier** (deterministic one-hop gap list from the draft's own citations, `qa/mechanical-verifier.mjs`)
**+ propose-then-check** (§5.B: model names candidate omissions, harness confirms against the
index — judgment never returns to the model) → grounded revise, ×2 rounds to fixpoint.

```bash
MODELS="Qwen3.6-27B-Q5-MTP-TP" ARMS="vanilla verify-mech" \
  QIDS="cur-3 mcp-5 persist-1 cur-6 cur-1" TIMEOUT_OVERRIDE=1800 \
  bash harness/sweep-models.sh harness/aisdk/runs/verify-mech-e1
```

(Same-session vanilla re-base included. The symbol index builds itself once per base SHA
into `/tmp/e0/verifier-index-<sha8>.json`; prebuild with
`node harness/qa/mechanical-verifier.mjs index --substrate /tmp/e0/librarian-refs --index-out ...`
if you want it off the first run's clock.)

**Falsifiable predictions** (from the offline validation, `qa/mechanical-verifier.md`):
- hard-5 recall ≈ **+0.10 vs same-session vanilla** (never-hit pool is +0.147; verifier
  reaches ~4/5 of those occurrences) — clearly outside the 0.08 noise floor;
- cur-3 and mcp-5 go to ~1.0 (their deterministic misses are caught 34/34 offline);
- cur-6 unchanged (`summarizeIssues` is a different-neighbourhood miss the verifier
  provably cannot reach — the §3.2 enumeration/inference boundary, now pre-registered);
- if the model ignores a concrete file:line gap list, that's a NEW failure mode
  (integration, not skepticism) — also informative.

Analysis afterwards: `python3 harness/qa/analyse-pooled.py` (symbol-level pooling picks
this up automatically; per-symbol paired McNemar vs the same-session vanilla).

## 3. Cheap add-on while models are loaded: n≥2 reps of the E1 arms

Per-symbol pooling (qa/pooled-analysis.md §2) showed the noise lives in 8 specific flaky
symbols; a second rep of both E1 arms halves the paired error bar for ~25 min of GPU.
Same command, second OUTROOT (`.../verify-mech-e1-rep2`).

## Not queued, deliberately

- E0 rename read-broad edit test (review §4.3) — after E1; verify-mech is the live lever.
- >128K cliff test — still deferred (review §4.5); evidence leans against it binding first.
