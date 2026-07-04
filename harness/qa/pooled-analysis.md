# Symbol-level pooled analysis (review §4.4) — zero GPU, run over the committed data

`analyse-pooled.py` re-reads every committed `qa-score.json` (which stores per-symbol
`citedRequired`/`missed`) and pools at the symbol level: ~34 Bernoulli trials per arm on the
hard-5 instead of 5 chunky means, paired McNemar where arm and vanilla ran the same question
in-session, and per-(qid,symbol) stability across all vanilla replicates. No model was run.

```
python3 harness/qa/analyse-pooled.py                          # sections 1–3
python3 harness/qa/analyse-pooled.py --focus --substrate DIR  # + section 4 (needs librarian @ base SHA)
```

## 1. The claim-ledger re-grade

| Claim | Was | Now |
|---|---|---|
| navmap3x recall gain | "probable, within noise" | **Still unresolved as a gain** — paired per-symbol c=+6/b=−2, exact p=0.29. Direction positive, evidence insufficient even pooled. The −63% peak claim remains the decisive half; stop quoting the recall half as a win. |
| Serena flat at <75K | solid on 9-qid means | **Confirmed and tightened**: 55 paired symbol trials, c=+2/b=−1 discordant, p=1.0. Dead flat. |
| Forced-verify flat | flat on 5-qid means | **Confirmed**: in-session (sweep block) +3/−2; cross-session +4/−3. Meanwhile wall-clock is 4–5× vanilla (325–401s vs 81–103s). Structure without skepticism costs time and buys nothing. |
| Vanilla recall (full 25-q corpus) | ~0.88 (one run, chunky) | **0.884 [0.826, 0.925]** Wilson 95% on 164 pooled symbol trials (qa-filter set). |
| Noise floor ±0.1–0.2/question | assumed from cur-1 ×4 | **Localised**: the noise lives in 8 specific flaky symbols (below); the rest of the corpus is deterministic run-to-run. |

## 2. The new result — recall headroom decomposes into behaviour vs noise

Across every committed vanilla run (4–5 replicate sessions per hard-5 question, TP
non-determinism between them), per-(qid,symbol) outcomes on the hard-5's 34 trials:

| class | n | share | meaning |
|---|---|---|---|
| always-hit | 21 | 62% | solved; not interesting |
| **never-hit** | **5** | **15%** | **deterministic behavioural miss — no amount of reps will find these** |
| flaky | 8 | 23% | the entire measured noise floor lives here |

The five deterministic misses, i.e. the mechanical verifier's target set:

| qid | symbol | reps |
|---|---|---|
| cur-1 | `intakeInboxItem` | 0/4 |
| cur-1 | `runCuration` | 0/4 |
| cur-3 | `MUTATES_SOURCE` | 0/5 |
| cur-3 | `touchesProtected` | 0/5 |
| mcp-5 | `resolveAllowNoAuth` | 0/5 |

Flaky (hits/reps): cur-1 `GroomingOperationSchema` 2/4, `applyIntakeJudgment` 3/4,
`applyOperations` 2/4; cur-3 `textHasSecret` 4/5; cur-6 `summarizeIssues` 1/5, `toTombstone`
4/5; persist-1 `createLibrarianStore` 1/5, `put` 2/5.

Implications:
- **Pooled expected vanilla recall on the hard-5 is 0.740.** Fixing only the five never-hit
  symbols is worth **+0.147** — more than any arm tested to date, and it is exactly the
  enumerable-completeness failure class the mechanical verifier (review §4.2) attacks.
- The flaky eight explain the ±0.1–0.2/question swings: each is one symbol flipping in a
  6–9 symbol rubric. Per-symbol pooling across sessions is therefore the right unit of
  analysis for every future arm comparison; per-question means at n=1 cannot beat it.
- cur-6's `summarizeIssues` at 1/5 explains the cur-6 "regressions" seen in the verify and
  sweep runs: vanilla's 1.000 there was the lucky draw, not the arm's fault.

## 3. Precision: dropped, not replaced

The review offered "drop or replace with extraneous-subsystem citations". The replacement
was built and measured (section 4 of the script, substrate at the runs' base SHA): cited
dict symbols with zero occurrences in the question's subsystem file-union.

Result: **0.0–1.1 per answer, rate 0.00–0.03, across every set and arm** — answers cite
almost exclusively within-subsystem symbols regardless of arm. Lack of focus is not a
failure mode this corpus exhibits, so the metric discriminates nothing. Verdict: **drop
precision from all reporting; keep `citedDictCount` as the descriptive verbosity column**
(it already does the §3.3 artifact-check job — e.g. navmap3x 50.8 vs vanilla 52.8 cited
dict symbols, so its recall movement is not citation-stuffing). `score-answer.mjs` keeps
emitting the field for file-format compatibility; nothing downstream reads it.

## 4. Wall-clock, now on the table (review §2.6)

Mean seconds per question, hard-5, from the same runs:

| arm | wall | vs vanilla | peak |
|---|---|---|---|
| vanilla (offload session) | 103s | — | 31.6K |
| navmap2 | 95s | 0.9× | 25.6K |
| navmap3 | 106s | 1.0× | 26.0K |
| navmap3x | 225s | 2.2× | **11.7K** |
| verify | 325–401s | 3.2–3.9× | 24–34K |

navmap3x buys its −63% peak with 2.2× wall (serialised sub-agents on a single-slot GPU);
the verify arm pays 3–4× wall for nothing. Any future arm gets this column by default.

## 5. Method notes

- Symbol trials within one question share a transcript (clustered); the exact sign test on
  discordants is reported alongside a conservative qid-level sign test. Nothing significant
  appears under either — the point is the *tightened absence* of effects, plus the stability
  decomposition, which needs no test.
- The recomputed cited-dict sets (identifier-token intersection) matched the stored
  `citedDictCount` on every run with a transcript — the scorer's word-boundary regex and
  token-set membership are provably equivalent on this dictionary.
- Vanilla replicates span sessions/days under TP non-determinism — the right substrate for
  a stability claim; same prompts, same base SHA (`49c6ae0c`), same model
  (`Qwen3.6-27B-Q5-MTP-TP`, verified from `metrics.json` per run).
