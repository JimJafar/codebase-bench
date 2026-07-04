# T1 — Context-envelope curve: recall vs real-code fill, and the KV-quant interaction

Parent: obsidian `2026-07-04-qwen-serious-work-ideation.md` (L1 layer). This is the
project's founding hypothesis — "the window (and intelligence degradation past ~150K) is
the limiter" — finally tested directly. Runs on Marvin after T0's epoch is cut (the curve
must be measured on the fixed template, not across the epoch boundary).

## Objective

Measure Qwen3.6-27B comprehension recall as a function of context fill using *real
repository code* as the fill, from 10K to 170K (serving ceiling -c 175000); locate the
degradation knee if one exists; separate model-intrinsic degradation from KV-cache-
quantization damage as far as 32GB VRAM allows.

## Design

- **Questions**: hard-5 (cur-1, cur-3, cur-6, mcp-5, persist-1) + 5 always-easy controls
  from the 25-q corpus (recall ≈ 1.0 at baseline: cur-2, mcp-4, persist-2, ret-1, sch-1).
  Controls detect gross capability collapse separately from hard-question sensitivity.
- **Fill**: deterministic, seed-fixed list of substrate source files *excluding the
  question's subsystem directories* (the file-union map from analyse-pooled.py), concatenated
  as a fenced "repository context" preamble in the first user message, truncated to hit the
  target token count (measured via the server `/tokenize` endpoint, not chars/4). Real code,
  plausible pressure, no needles. The agent loop and tools are unchanged — fill displaces
  nothing, it only occupies.
- **Fill levels**: {10, 40, 75, 110, 145, 170}K target *total-context* at first request
  (fill sized = target − system − question − tool defs). n=3 reps, temp 0, serial, health-
  gated (sweep-models.sh conventions).
- **KV-quant block** (hardware-bounded): f16 KV doubles cache bytes → -c must drop to
  ~80–85K on this box, so f16-vs-q8_0 is compared at matched fills **{40, 75}K** only.
  Direction probe at high fill: **q4_0 KV at {75, 145}K** vs q8_0 — if degradation is
  quant-sensitive in that direction, q8-vs-f16 extrapolation above 85K is flagged plausible
  and the "rent an H100 for one afternoon" decision (f16 @ 170K) becomes data-driven.
- **Metrics**: per (question × fill × kv): symbol recall (existing scorer), wall seconds,
  prefill+decode t/s (from llama-swap metrics), peak. Analysis = per-symbol pooling
  (analyse-pooled.py), curve with Wilson CIs; knee = first fill whose pooled recall drops
  > 0.08 (noise floor) below the 10K point with non-overlapping CIs.

## Success criteria (testable)

1. **The curve exists**: pooled recall (with CIs) at all 6 fills × q8_0, n=3, committed as
   data + one table; controls and hard-5 reported separately.
2. **A verdict is forced**, one of: (a) *knee located* within ±35K (one fill step) — the
   founding theory holds with a number; (b) *flat to 170K* (all deltas ≤ 0.08, CIs overlap)
   — the theory is dead on this model/box and the L2 verdict stands alone; (c) *controls
   collapse but hard-5 flat* or vice versa — mode documented (attention vs difficulty).
   Pre-registered here, graded in the results doc.
3. **KV attribution bounded**: f16-vs-q8_0 paired per-symbol comparison at {40,75}K and
   q4_0-vs-q8_0 at {75,145}K, each n=3, with an explicit statement of what the box CANNOT
   determine (f16 above 85K).
4. **Cost table**: wall and prefill t/s per fill level — the practical price of running
   fat contexts on this hardware, stated per question.
5. **Reproducible**: one driver script, resumable (skip-if-scored), fill assembly
   deterministic from (seed, qid, target) — a re-run reproduces byte-identical fills.

## Key decisions / assumptions

- **Real-code fill, not synthetic**: NIAH-style needles don't transfer to code
  comprehension; adjacent-subsystem source is the pressure a real large-repo session
  produces. Consequence accepted: fill is *distracting but never answer-relevant* by
  construction (out-of-subsystem), so this measures degradation-under-load, not retrieval
  precision. That is the founding theory's actual claim ("intelligence degrades"), so it is
  the right instrument.
- **Fill in the first user message** (not system): keeps the system prompt identical to
  every prior run; cache-friendly across reps of the same (qid, fill).
- -ctk/-ctv accept f32,f16,bf16,q8_0,q4_0,… (llama.cpp common/arg.cpp via context7,
  2026-07-04); llama-swap gets three sibling 27B entries (Q5-MTP-TP-KV{Q8,F16,Q4}) differing
  only in -ctk/-ctv/-c.
- **One accidental prior data point**: qa-navmap/cur-1-vanilla reached 148.1K organically
  and scored its usual 0.667 — weak evidence for flatness; the curve will confirm or refute.
- Substrate provides ~654K tokens of source (410 files) — 170K fills never repeat material
  within one prompt.

## Scope boundaries

- **In**: 27B, comprehension corpus, the one serving stack, fills to 170K.
- **Out**: other models (the sweep owns generality); >175K (hardware); agentic-accumulation
  degradation (multi-step context growth — different mechanism, T2's territory); RULER-style
  synthetic batteries; changing sampler settings.

## Open questions

- If the knee sits inside the {110→145}K step, do we buy one afternoon of H100 to run f16
  at 170K (ideation Q3)? Decide with the curve in hand.

## Tasks (ordered)

- [ ] 1. Fill assembler: `harness/envelope/build-fill.mjs` — (seed, qid, targetTokens) →
      deterministic file list (excludes qid's subsystem dirs) → concatenated fenced fill,
      token-sized via `/tokenize`.
      Accept: same inputs → byte-identical output; token count within ±2% of target;
      cur-1's fill contains zero files from the curator subsystem union.
- [ ] 2. Driver: `harness/envelope/run-envelope.sh` — sweep-models.sh conventions (health
      gate, cooldown, skip-if-scored, cheap-first), matrix {10 qids} × {6 fills} × n=3 on
      the default (q8_0) entry, scoring via score-answer.mjs.
      Accept: dry-run mode lists 180 runs; a 2-run smoke on the live box scores and lands
      run dirs in the standard layout.
- [ ] 3. llama-swap entries `…-KVF16` (-c 80000) and `…-KVQ4` (-c 175000), same UUID pins.
      Accept: both load and answer a 1-token health probe; /props confirms cache types.
- [ ] 4. Main curve block on q8_0 (criterion 1). Accept: 180/180 scored or documented-
      skipped; pooled table generated by analyse-pooled.py extension `--by-fill`.
- [ ] 5. KV blocks: f16 @ {40,75}K and q4_0 @ {75,145}K, hard-5 only, n=3 (90 runs).
      Accept: paired per-symbol tables committed (criterion 3).
- [ ] 6. Results doc `harness/envelope/ENVELOPE-RESULTS.md`: curve, verdict against the
      pre-registered interpretations, KV attribution statement, cost table; obsidian
      ideation doc updated with the verdict line.
      Accept: doc grades criterion 2 explicitly as (a)/(b)/(c).
