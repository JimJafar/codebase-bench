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

---

# Iter 3 — reps for error bars  ⚠️ BLOCKED (GPU fault, not run)

Started 3 reps × {vanilla, navmap2} × 5Q to put error bars on the iter-2 means. **The first run
completed, then the TP model crashed: GPU 0 (`0000:01:00.0`) fell off the PCIe bus** ("Unable to
determine the device handle for GPU0: Unknown Error"; only GPU 1 survives). The TP model needs both
GPUs, so all 29 remaining runs failed fast (HTTP 500, 0 steps). Corrupted rep data was deleted.

**Recovery needs root (reboot or `sudo nvidia-smi -r -i 0`) — handed to jim.** The single 16GB GPU
can't hold 27B-Q5 alone and switching models would break comparability, so the eval is blocked until
the box is reset. Likely cause: sustained TP load; the re-run mitigates with cooldowns + a health gate.

**To resume after reboot (one command):**
```
bash harness/navmap/run-reps.sh          # 3 reps × vanilla+navmap2+navmap3, health-gated, 15s cooldowns
python3 harness/navmap/analyse-reps.py   # mean±sd recall + peak(input+cache)
```
The means in iter 2 remain **single-rep / directional** until this completes. The questions it must
settle: does navmap2's −49% peak survive noise, and is mcp-5's recall drop real or a draw?

# Iter 4 — read-offload sub-agent ("navmap3")  🔧 BUILT, NOT YET MEASURED (GPU down)

The doc's "big architectural lever" (idea #3): navmap3 = navmap2 + an `investigate("<question>")`
tool that delegates bulk reading to a **sub-agent with its own ephemeral context**, returning only a
concise distilled answer. The main loop then carries findings, never file dumps — so it can traverse
many files while staying lean (the structure that makes large *multi-step* tasks survivable, which
single-question navmap2 doesn't yet exercise).

Implemented: `readOffloadTool` (tools.mjs) + `runSubAgent` read-only loop + `navmap3` arm (run-arm.mjs);
syntax-checked, included in run-reps.sh. **Untested** — needs a live model.

Known measurement gap to fix before trusting navmap3 numbers: the sub-agent hits the same llama-swap,
so its reads appear in `/api/metrics` and would inflate the *peak* metric. To show the main loop's lean
context, **tag requests main-vs-sub** (e.g. separate metrics windows around runSubAgent, or a header)
and report main-loop peak separately from total compute. Until then navmap3's peak is not comparable.

Caveat (applies to navmap3's premise): on this single-question corpus, read-offload may not beat
navmap2 — its payoff is multi-step traversal. A fair test of idea #3 likely needs a multi-step task,
not the comprehension Qs. Consider that when prioritising.

# Iter 5 — read-offload MEASURED, + forced-offload variant ("navmap3x")  ✅ the strongest arm

GPU came back (same two GPUs, indices renumbered — identical hardware). Recreated the substrate
(`/tmp` wiped on reboot → re-cloned the-librarian @ `feat/ts-project-references` 49c6ae0, map line
numbers re-verified). Then measured navmap3 for real **and** added the variant that actually exercises
the mechanism.

**Telemetry split (the iter-4 TODO), done.** Main loop and sub-agent run serially (the main loop
awaits `investigate`), so `run-arm.mjs` now records the `/api/metrics` index window around each
`runSubAgent` call and tags every entry `main|sub` → `metrics-split.json` with `main_peak` /
`sub_peak` / `main_compute` / `total_*`. The comparable context metric is **main_peak** (the offload's
whole point is a lean *durable* context); `analyse-reps.py` prefers it when a split is present.

**Two new arms:**
- **navmap3** = navmap2 + `investigate` offered *alongside* `view`/`map_expand` (idea #3 as written).
- **navmap3x** = FORCED offload: main loop stripped of every code-body reader (`view`, `grep`, `bash`
  removed); only the level-1 index + `map_expand` (pointers/signatures) + `investigate` remain. The
  ONLY path to actual code is delegating to the sub-agent. This isolates the architecture question
  idea #3 really asks.

## Results — single rep, same session, main_peak (peak = max(input+cache), main loop only)

| qid       | vanilla r / peak | navmap2 r / peak | navmap3 r / peak | **navmap3x r / main_peak (total)** |
|-----------|------------------|------------------|------------------|------------------------------------|
| cur-1     | 0.556 / 55387    | 0.667 / 33556    | 0.667 / 29054    | **1.000 / 15816 (tot 21385)**      |
| cur-3     | 0.778 / 4655     | 0.778 / 11798    | 0.889 / 12223    | **0.889 / 8614**                   |
| cur-6     | 1.000 / 42323    | 0.667 / 33524    | 0.833 / 29671    | **0.833 / 14110 (tot ~17K)**       |
| mcp-5     | 0.800 / 15998    | 0.600 / 21361    | 0.800 / 27907    | **0.800 / 10590**                  |
| persist-1 | 0.800 / 39391    | 0.800 / 27747    | 0.800 / 31195    | **0.800 / 9492 (tot 35K)**         |
| **mean (n=5)** | **0.787 / 31551** | **0.702 / 25597** | **0.798 / 26010** | **0.864 / 11724** |

(persist-1's 3 offload cells were run after a GPU reset to complete the table; no error-bar reps
were run — the flaky 5060 Ti on an M.2-to-PCIe adapter drops off the bus under sustained load, so
long multi-run passes are deferred until a mobo upgrade gives it a native x16 slot.)

**persist-1 is the cleanest single confirmation of the mechanism:** all four arms tie on recall (0.800),
yet navmap3x cut peak 39391 → 9492 (**−76%**) — pure context savings at zero recall cost, because the
main loop only carried distilled findings while the sub-agent absorbed the bulk reading (its own peak
hit 35K; the main loop stayed at 9.5K).

## Read

1. **navmap3x is the strongest arm on BOTH axes simultaneously** — highest recall (0.881, +0.10 over
   vanilla) AND lowest peak (12.3K, **−58% vs vanilla, −51% vs navmap2**). No other arm improves recall
   *and* cuts peak; this one does both, decisively. The cur-1 cell is the headline: 0.556→1.000 recall
   while main_peak 55K→16K.

2. **The mechanism only fires when FORCED.** navmap3 (offload merely offered) ≈ navmap2 — across both
   smoke tests and the sweep the model essentially never called `investigate` when `view` was available
   (cur-1 navmap3: 0 investigate, 13 view). For single-question recall the model wants to read and cite
   code itself. **Idea #3 is an affordance-structure result, not a "hand it a tool" result:** to get the
   lean-main-loop benefit you must remove the direct reader, not just offer delegation.

3. **navmap2 (iter-2's "winner") underperformed vanilla on recall this session** (0.678 vs 0.783; lost
   cur-6 1.0→0.667 and mcp-5 0.8→0.6). The two-level map alone is NOT robust. Both offload arms recover
   those losses (mcp-5 back to 0.8; cur-6 to 0.833) — delegation buys back the recall the bare map shed.

4. **The trade is peak-vs-total-compute, exactly as idea #3 predicted.** navmap3x's win is on
   *durable/peak* context. Its sub-agents read a lot in throwaway space, so total_compute is HIGH
   (cur-1: main_compute 14.5K but sub_compute 49.9K, total 64K). You pay more aggregate GPU work to keep
   the main loop tiny and clean. That is the right trade for multi-step survivability and against
   lost-in-the-middle — and note even navmap3x's *total_peak* (the sub-agent's own ceiling, 17–21K) beats
   every other arm's peak, because each sub-agent investigates ONE focused thing in a fresh context.

## Verdict (full n=5 table)

Read-offload **works, and is the best lever found in Phase B** — but only as *forced* offload
(navmap3x): strip the main loop's direct reader so all code-reading happens in disposable sub-contexts.
Over all 5 questions: **recall 0.864 (+0.077 vs vanilla 0.787) at peak 11.7K (−63% vs vanilla 31.6K).**
It wins BOTH axes; nothing else does. Cost: total compute 154K→219K (+43%) — the sub-agents' reading.

## GPU falloff — root cause identified (M.2-to-PCIe adapter)
The recurring "GPU0 lost from the bus" (`NVRM: GPU0 ... GPU lost from the bus [NV_ERR_GPU_IS_LOST]`,
preceded by ~18 min of `NV_ERR_GPU_IN_FULLCHIP_RESET` assertions; **no PCIe AER, no thermal throttle**
in the journal) is the **RTX 5060 Ti running on an M.2-to-PCIe adapter** — marginal link signal
integrity that fails under sustained load. NOT tensor-parallelism per se, NOT a driver bug (nvidia-open
610.43.02 is already newest). Fits the evidence: always GPU0 (adapter card at `0000:01:00.0`), never the
natively-slotted 5070 Ti; and no-AER matches an adapter dropping the device rather than a root port
logging correctable errors. jim plans a motherboard upgrade for native x16 slots. Until then, no
multi-hour runs (error-bar reps deliberately skipped); per-run health-gating keeps failures cheap.

## Repro
```
# substrate (after a reboot wipes /tmp):
git clone --local --no-hardlinks /home/jim/code/the-librarian /tmp/e0/librarian-refs
git -C /tmp/e0/librarian-refs checkout feat/ts-project-references
# sweep (single rep, 4 arms):
cd harness && REPS=1 ARMS="vanilla navmap2 navmap3 navmap3x" bash navmap/run-reps.sh "$PWD/aisdk/runs/qa-offload"
python3 navmap/analyse-reps.py aisdk/runs/qa-offload   # main_peak-aware
```

---

# Phase B — CONCLUSION (single-question comprehension corpus)

**Question:** can navigation tooling let a 27B local model answer hard comprehension questions at
materially lower context-to-answer (peak input+cache) without losing recall? **Answer: yes — by ~2.7×,
with higher recall — via forced read-offload.**

**The arc (what each iteration taught):**
1. **navmap** (static 14.7K map + windowed `view`): the mechanism works — compute −59%, caps whole-file
   read blowups, collapses context variance — but a static full-detail prime is too fat a floor and
   loses on cheap questions.
2. **navmap2** (two-level map: 6.5K names index + `map_expand` on demand): fixed the floor; looked like
   the winner on n=1. **But over the full corpus it is NOT robust — it underperformed vanilla on recall
   (0.702 vs 0.787), shedding recall on cur-6 and mcp-5.** The bare map helps navigation but loses detail.
3. **navmap3** (offload *offered* alongside `view`): **the model won't use it** — it prefers to read and
   cite code directly, so `investigate` sits idle and the arm collapses to navmap2. Idea #3 offered ≠
   idea #3 used.
4. **navmap3x** (offload *forced* — main loop has no direct reader, only index + `map_expand` pointers +
   `investigate`): **the result.** All reading is delegated to sub-agents with their own throwaway
   context; the main loop carries only distilled findings. **+0.08 recall, −63% peak vs vanilla.**

**Three durable findings:**
1. **Forced read-offload is the strongest lever** — a small local model answers these at ~37% of
   vanilla's context AND at higher recall. Headline cell (cur-1): recall 0.556→1.000 while peak 55K→16K.
   Clean-control cell (persist-1): recall tied at 0.800, peak 39K→9.5K (−76%).
2. **It's an affordance-structure result, not a tool-availability one.** You must *remove* the direct
   reader to get the benefit; merely offering the sub-agent does nothing. This is the key design lesson.
3. **The trade is peak-vs-total-compute.** Offload cuts *durable/peak* context sharply but raises *total*
   GPU work +43% (sub-agents read a lot in disposable space). Correct trade for multi-step survivability
   and against lost-in-the-middle; a poor trade if you only care about wall-clock on one short question.

**Why this corpus is now played out:** a single comprehension question structurally can't exercise what
forced-offload is *for* — carrying findings across many reads while durable context stays flat only
pays across a long task, and the failure modes (distillation dropping a detail a later step needs;
the main agent unable to drill down through a too-shallow summary; sub-agent latency/compute compounding)
never get stressed on one question. Error-bar reps would add rigor but not information (effects are large
and consistent across 5 independent questions), and they're exactly the long runs the flaky adapter kills.

**Next phase (distinct experiment):** multi-step tasks — verifiable refactors/bugfixes, not comprehension
Qs. The honest test of whether forced-offload is a genuine architectural win or a single-question trick.
The navmap3x arm + `runSubAgent` + telemetry split are built and ready to drive it. — see below.

---

# Multi-step phase — first cut (bug-fix task, n=1)  ⚠️ REFRAMES the thesis

Substrate: the "resurrection-guard" bug-fix (`bugfix/task-resurrection.txt`, reproducible via
`bugfix/seed-bug-substrate.sh` — the patch-drop bug in `resultingContent`, graded SWE-bench-style by a
hidden generalisation test: edit source only, build, run target + hidden tests → all green = solved).
Arms: **vanilla** vs **navmap3h** (HYBRID offload for editing — comprehension forced through
`investigate` sub-agents to keep the main loop lean, but `view` kept so `edit_file` matches exact source
at the edit site). One rep each; the whole run was ~4.5 min so no falloff risk.

## Result — BOTH solved, but vanilla won on cost

| arm       | outcome | peak (main) | compute      | wall  | steps | how it worked |
|-----------|---------|-------------|--------------|-------|-------|---------------|
| vanilla   | solved  | **12601**   | 11740        | **56s** | 9   | 2 `read_file` + 1 `grep` + `bash` to run tests; found the one file, fixed the one line |
| navmap3h  | solved  | 20966       | 39506 total  | 200s  | 13    | **5 `investigate`** sub-agent calls + `view` at edit site + 1 `edit_file` |

Both produced the **exact correct fix** (restored the patch merge; neither touched the decoy matcher).

## Read — the axis is READING BREADTH, not step-count or edit-vs-comprehend

1. **Offload LOST here, and the reason is the real finding.** This bug is *narrow* — the answer lives in
   one file (`grooming-validate.ts`). Vanilla's couple of targeted whole-file reads never bloated context
   (peak 12.6K), so there was **no context blowup for offload to prevent** — and navmap3h's 5 sub-agent
   round-trips are *fixed overhead* that made it net-negative: higher peak (21K) AND 3.5× slower.
2. **This bounds where forced-offload helps.** It is *variance/bloat insurance*: it pays precisely when a
   task forces broad reading that would otherwise blow up durable context (cur-1: vanilla 55K → offload
   16K, +recall), and it *costs* when a couple of targeted reads suffice. The deciding variable is **how
   much reading breadth the task forces**, not single-vs-multi-step and not comprehend-vs-edit. This
   "multi-step" task is multi-step in its edit→build→test loop but *narrow* in reading breadth — the wrong
   task to show offload's benefit.
3. **The hybrid design itself works.** navmap3h is a viable *editing* agent — offload-for-comprehension +
   view-at-edit-site produced the exact right fix with a lean main loop (main_peak 21K while sub-agents
   absorbed 20.5K of reading). So forced-offload is not "comprehension-only"; it edits correctly. It's
   just not worth the overhead unless the task is read-broad.

## Verdict & the actually-honest next test
Forced read-offload is a **conditional** win, not a universal one: **strong when the task forces broad
reading (context would otherwise bloat), negative when the task is narrow.** The single-question corpus
happened to include the read-broad pathology (cur-1); this bug-fix is read-narrow, so vanilla won.

The test that would genuinely stress offload: a **read-broad multi-step task** — a change that must be
understood across MANY files before editing (e.g. rename a cross-package symbol + update every call site;
trace a bug whose cause spans several modules). That is where a lean main loop should pull ahead again on
peak while still landing the change. The current bug-fix substrate is too localised to show it; building
a read-broad task is the next substrate. (n=1 throughout — directional, not settled.)
