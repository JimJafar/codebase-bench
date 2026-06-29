# Phase-B first cut — repo-map prime + windowed reads ("navmap")

Tests the [[2026-06-28-context-efficient-navigation-for-local-models]] thesis: does priming the
model with a repo map (idea #1) + pointer-first windowed reads (idea #2) cut **context-to-answer**
at equal recall? Same model (`Qwen3.6-27B-Q5-MTP-TP` @ :8033, temp 0), same substrate
(`/tmp/e0/librarian-refs`, the-librarian @ `feat/ts-project-references`), same 5 hard-tail questions,
same scorer (`qa/score-answer.mjs`). Both arms re-run in one session (box had rebooted; the
documented baseline is from a different model load and not bitwise comparable — noise floor is large).

**navmap arm** = whole-file `read_file` removed, replaced by a windowed `view` (≤160 lines); system
prompt primed with a **14.7K-token** repo map (every `packages/*` source file → exported symbols +
signatures + definition line). Built by `build-map.mjs` (reuses the groundtruth ts-morph project).

## Results (peak = max(input+cache) — the corrected metric; input-only under-reports navmap because the map caches)

| qid       | vanilla recall | navmap recall | vanilla peak | navmap peak | vanilla compute | navmap compute |
|-----------|---------------|---------------|--------------|-------------|-----------------|----------------|
| cur-1     | 0.667         | **0.444**     | **148131**   | 43351       | ~140K           | ~22K           |
| cur-3     | 0.778         | 0.778         | 4655         | **24654**   | low             | low            |
| cur-6     | 0.667         | 0.667         | 44327        | 43320       | —               | —              |
| mcp-5     | 0.800         | 0.800         | 14731        | **27731**   | —               | —              |
| persist-1 | 0.800         | 0.800         | 42204        | 43522       | —               | —              |
| **mean**  | **0.742**     | **0.698**     | **50810**    | **36516**   | **49832**       | **20349**      |

## Read

1. **The doc's success criterion is NOT cleanly met.** Target was "equal recall at materially lower
   context (e.g. 75K→15K)". navmap's mean peak is −28%, but that is **entirely** one vanilla runaway
   (cur-1 blew to 148K — turn 2 alone took a 124K input when the model fired 7 read_file + 7 grep and
   got ~124K of whole-file content back at once: the canonical pathology). **Excluding cur-1, navmap is
   slightly WORSE on peak** (35K vs 26K) — the 14.7K map floor exceeds what vanilla spends on the easy
   questions (cur-3 4.7K, mcp-5 14.7K).

2. **What IS robust: compute (fresh prefill) −59%** (49.8K → 20.3K). The map caches once; windowed
   reads are tiny; the model re-prefills far less every turn. Real GPU-work / latency win, not
   outlier-driven.

3. **navmap collapses context VARIANCE.** vanilla peak ranges 4.7K–148K (32× spread); navmap
   24.7K–43.5K (1.8×). navmap behaves as a context **ceiling** — it caps catastrophic blowups (cur-1
   148K→43K) but adds a **floor** (the 14.7K map). Predictable context is valuable for multi-step
   tasks, but it's a different win than "halve context".

4. **Recall held on 4/5; cur-1 navmap dropped to 0.444** — leaner exploration under-covered the
   hardest question (missed `applyOperations`, `applyIntakeJudgment` that vanilla found). Could be
   noise (cur-1 is the known-noisy question) or real satisficing: the map gives the model a false sense
   it has seen enough. Needs reps to separate.

5. **The 14.7K map floor is the bottleneck.** The doc estimated 2–5K; the real repo is 356 files / 22K
   full, 14.7K for `packages/*` only. A static full-detail prime is the wrong shape — it pays for every
   symbol on every question.

## Verdict & next lever

Mechanism **validated** (windowed reads + cached map slash compute and cap blowups) but the **static
map is too fat to win on peak**. The clear next iteration is to make the map cheaper without losing the
pointer index:

- **Two-level / on-demand map** (recommended): prime with a tiny top-level index (file paths + export
  *names* only, ~2–3K), add a `map_expand(file)` tool that returns full signatures on demand. Pointer-
  first applied to the map itself — keeps the floor low while preserving detail. Most aligned with the
  doc's "carry pointers, dereference on demand".
- **Ranked/budgeted map** (aider-style PageRank to a ~5K budget) — risk: drops the file a question
  needs (recall), and hard to do without peeking at this corpus.

Caveat: **n=5, single rep, large noise** (cur-1 vanilla was 58K documented vs 148K here — same config).
The compute −59% and variance-compression are the trustworthy signals; the peak mean and cur-1 recall
drop are within the noise and need ≥3 reps before they're load-bearing.

## Repro
```
E0_REPO_ROOT=/tmp/e0/librarian-refs node harness/navmap/build-map.mjs --out harness/navmap/repo-map.txt
cd harness && ARMS="vanilla navmap" QIDS="cur-1 cur-3 cur-6 mcp-5 persist-1" \
  LIB=/tmp/e0/librarian-refs bash run-qa.sh "$PWD/aisdk/runs/qa-navmap"
# NB: run-qa.sh SUMMARY prints input-only peak (wrong for navmap — map caches). Use input+cache.
```

---

# Iter 2 — two-level on-demand map ("navmap2")

Fixes iter-1's bottleneck (the 14.7K static map floor). Prime shrunk to a **6.5K level-1 index**
(per file: exported symbol NAMES only). Detail is fetched on demand: `map_expand("<file>")` returns
that file's full signatures + line numbers (sliced from repo-map.txt at call time), then `view()`
reads the code window. Pointer-first applied to the map itself. Same model/substrate/Qs; iter-1's
vanilla+navmap numbers are from the same model load (no reboot since), so directly comparable.

## Results (peak = max(input+cache))

| qid       | vanilla r / peak  | navmap r / peak   | **navmap2 r / peak**  |
|-----------|-------------------|-------------------|-----------------------|
| cur-1     | 0.667 / 148131    | 0.444 / 43351     | **0.778 / 34506**     |
| cur-3     | 0.778 / 4655      | 0.778 / 24654     | **0.778 / 11798**     |
| cur-6     | 0.667 / 44327     | 0.667 / 43320     | **0.833 / 33749**     |
| mcp-5     | 0.800 / 14731     | 0.800 / 27731     | **0.600 / 21361**     |
| persist-1 | 0.800 / 42204     | 0.800 / 43522     | **0.800 / 27747**     |
| **mean**  | **0.742 / 50810** | **0.698 / 36516** | **0.758 / 25832**     |
| mean ex cur-1 | 0.761 / 26479 | 0.761 / 34807     | **0.753 / 23664**     |
| compute   | 49832             | 20349             | **16961**             |

## Read

1. **navmap2 is the first arm to meet the doc's bar: lower peak at equal/better recall.** −49% peak
   (50.8K→25.8K) with recall slightly ABOVE vanilla (0.758 vs 0.742). Unlike iter-1's navmap (whose
   peak win was one outlier), **navmap2 still wins peak with cur-1 removed** (23.7K vs 26.5K) — robust.
2. **The two-level map recovered recall the fat map lost.** cur-1: navmap 0.444 → navmap2 0.778;
   cur-6 0.667 → 0.833. Why a SMALLER prime helps recall: the level-1 names index is a clean global
   "table of contents" the model scans for the right symbols, then dereferences precisely — vs the fat
   map burying the model in signatures, or vanilla blind-grepping. The model issued more, cheaper
   tool calls (18–23 map_expand/view cycles) instead of few fat reads.
3. **Compute −66% vs vanilla** (16.9K) — cached prime + tiny windows; the leanest arm by far.
4. **One regression: mcp-5 0.8→0.6.** The two-level indirection spread the model across many files
   (18 tool calls) and it missed 2 required symbols. Could be noise (single draw) or real — flagged
   for the reps pass.

## Verdict
Two-level map is the winner so far and the design to carry forward. It turns the iter-1 mechanism
(cached map + windowed reads cut compute & cap blowups) into an actual peak win at held recall, by
removing the static floor. Open risk: still **n=5, single rep**; cur-1 swung 0.444→0.778 and mcp-5
dropped — the means need error bars (iter 3).
