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

## 4. THEN — T0 tool-call integrity audit + template fix (spec: `specs/t0-toolcall-integrity.md`)

Added 2026-07-04 after the abysslover/qwen36_tool_calling_failure find (likely cause of the
Pi/opencode crash class; obsidian note `2026-07-04-qwen36-tool-calling-template-failure`).
Strictly AFTER the sweep block and E1 — the template fix is a new baseline epoch and must
not land mid-experiment. Committed AI-SDK runs are clean (zero parse failures), so this
audits the *cross-harness* channel, then cuts the epoch in llama-swap-config.

## 5. THEN — T1 context-envelope curve (spec: `specs/t1-context-envelope.md`)

The founding ">150K intelligence cliff" theory, tested directly on the fixed-template
epoch: recall vs real-code fill {10→170}K, n=3, plus the KV-quant attribution blocks
(f16 @ matched low fills, q4_0 direction probe at high fill). Pre-registered verdicts in
the spec; one accidental prior data point (cur-1 at 148.1K, no collapse) argues flat.

## 6. Add-on — nvfp4/batched-backend validation block (cheap; feeds the foreman backend policy)

Added 2026-07-05 after Jim's correction: the Z890 vLLM re-benchmark (qwen36-nvfp4, TP=2)
measured 462 tok/s aggregate at 32 concurrent vs ~60 single-stream — so foreman fan-out
phases (read-only investigators/verifiers) should batch on vLLM, not run serially. Two
unmeasured cells gate that policy, both reusing existing machinery:

1. **Quant quality**: vanilla hard-5 on `qwen36-nvfp4` vs the Q5 entry, n=3, serial,
   scored + per-symbol pooled (`analyse-pooled.py`). Decision rule: paired per-symbol
   delta ≤ noise floor (0.08) → nvfp4 usable for fan-out workers.
2. **Tool-call integrity on a 4-bit quant**: T0's battery (`harness/toolcall/battery.mjs`)
   against the nvfp4 entry — 4-bit is the community's documented line for tool-syntax
   degradation; measure, don't assume.
3. (Optional, 15 min) batched-vs-serial output drift: same 5 prompts at batch 1 vs 16,
   temp 0 — quantify the batching non-determinism before any batched eval is ever trusted.

## Not queued, deliberately

- E0 rename read-broad edit test / oracle-gated edit loop (T2) — spec after T0/T1/E1 land;
  it composes with E1's outcome (which verifier feeds the loop).
- >175K contexts, other models' envelopes, RULER-style synthetic batteries — see the
  ideation doc's Not-Doing list (obsidian `2026-07-04-qwen-serious-work-ideation`).
