# Why Opus solves these and Qwen doesn't — a PROCESS comparison

Same 5 hard-tail comprehension questions, same substrate (`/tmp/e0/librarian-refs`,
the-librarian @ `feat/ts-project-references`), same scorer. Opus run as 5 parallel Agent-tool
sub-agents (general-purpose, model=opus), each told to solve the question AND record exactly how.
Qwen = the vanilla arm from `aisdk/runs/qa-offload/rep1/*-vanilla` (full step/tool traces).
Evidence: `process-study/opus-logs/*-process.md`, `process-study/opus-answers/*.txt`.

## Scores (same automated symbol-recall scorer)

| qid       | Opus  | vanilla Qwen |
|-----------|-------|--------------|
| cur-1     | 0.667 | 0.556 |
| cur-3     | 1.000 | 0.778 |
| cur-6     | 1.000 | 1.000 |
| mcp-5     | 0.800 | 0.800 |
| persist-1 | 1.000 | 0.800 |
| **mean**  | **0.893** | **0.787** |

NB the scorer is a lossy *symbol-recall* proxy (did the answer name the rubric's expected symbols),
not a quality judge — e.g. Opus cur-1 0.667 is docked for not naming the apply-layer entry points
`runCuration`/`applyOperations`/`intakeInboxItem` (it keyed its answer on the schema→validate→decide
spine). So the earlier "Opus got 100%" was a looser judge; on this scorer Opus is 0.893. **The recall
number is not the finding — the process is.**

## The finding: it is NOT tools, volume, or context — it is the CONTROL LOOP

**Tool-call VOLUME is nearly identical** — this kills "the frontier model just does more":

| qid | Qwen tool-calls | Opus tool-uses |
|-----|-----------------|----------------|
| cur-1 | 15 | 16 |
| cur-3 | 2 | 7 |
| cur-6 | 11 | 13 |
| mcp-5 | 13 | 17 |
| persist-1 | 13 | 16 |

Same budget of greps + reads. Neither used a repo-map or any special tooling (both just `grep`+`read`).
The difference is entirely in *what the calls are for*.

### Qwen's process (all 5, from the traces): locate → bulk-read → satisfice → commit
- One **linear pass**: a burst of greps to locate, then a burst of **whole-file** reads, then answer.
- **Zero re-reads, zero iteration** across all five runs. It never goes back.
- **Satisficing is explicit and identical every time** — every final step opens with a near-verbatim
  *"Now I have a comprehensive/complete understanding — let me answer."* It declares completeness and stops.
- **No verification** — it never confirms a cited symbol exists/does what it claims, never checks the
  completeness of an "enumerate every X" list, never reconciles a contradiction. It believes its first pass.
- Worst case cur-1 (0.556): 6 greps + 9 whole-file reads in one sweep → "comprehensive understanding" →
  answered, having never gone looking for the apply-layer functions it was missing.

### Opus's process (all 5, from the process logs): survey → pin → trace → VERIFY → ITERATE → reconcile → commit
1. **Survey then pin the spine** — `find`/`git ls-files` to localize, then grep the *named symbols in the
   question* to fix the trace's endpoints before reading a line.
2. **Trace to the leaf, 3–4 hops** — e.g. `memoryHasSecret`→`textHasSecret`→`redactSecrets`; backends down
   to the actual `fs.writeFileSync`. Ranged reads on long files, whole-file only on short dense ones.
3. **Verify claims against code — including NEGATIVES.** This is the biggest differentiator:
   - mcp-5: confirmed *"none of the seven tools set adminOnly"* with a **zero-hit scoped grep**, not an assertion.
   - persist-1: **re-ran a narrowed grep to enumerate exactly six write sites** before claiming completeness.
   - cur-1: verified *"decideApplication has exactly two call sites"*, archive's guards are vacuous —
     **against the code, explicitly not trusting header comments**.
   - cur-6: verified the egress-vs-ingress distinction against the actual **types** (`GroomingMemoryRecord`
     vs `GroomingMemoryInput`/`Patch`).
4. **Iterate — revise the hypothesis after seeing more code:**
   - cur-6: initial **2-layer hypothesis expanded to 6** touchpoints after reading.
   - cur-1: discovered intake's wire vocab (`create/augment/supersede/…`) is **not** the unified six and
     folds through `INTAKE_OPERATION_OF` → **reworked** the answer around the canonical `CuratorOperationType`.
   - persist-1: split the vault into two byte-write sub-layers, then merged back to land on "three".
5. **Reconcile red herrings** — persist-1: excluded the GIT_ASKPASS helper (deleted in a `finally`, not
   durable). cur-1: noted archive/split "always propose" is enforced *twice*.

### The crux
> **Opus disbelieves its first draft and checks it; Qwen believes its first pass.**
> Same tools, same volume, no map. The frontier model runs an internal loop —
> *hypothesize → verify (incl. negative/completeness checks) → find the gap → read more → confirm* —
> and refuses to commit until claims are checked and "every X" lists are actually enumerated. The local
> model runs *locate → read once → declare "complete picture" → commit*, and its errors are almost all
> **premature-stop / unverified-completeness** omissions, not wrong findings or missing tools.

## Where this says to look next

The gap is a **reasoning-process gap, not a navigation/context gap** — which reframes this whole line of
work. Navmap (navigation tooling) gave fragile gains; offload (fresh-context sub-agents) gave bigger ones
*precisely because a focused sub-task with a clean context partially forces completeness*. But the direct
lever is the loop Opus runs internally and Qwen doesn't.

**Proposed next arm — a "verify/iterate scaffold" for Qwen** (a process scaffold, not a nav scaffold):
1. **Decompose** the question into an explicit checklist (every sub-part; every "enumerate every X").
2. **Draft** an answer.
3. **Verify** each claim against code — grep to confirm each cited symbol exists and does what's claimed;
   grep to confirm the *completeness* of each enumeration (the negative/exhaustiveness check Qwen skips).
4. **Find gaps / contradictions → iterate**, and only then commit.

Prediction: forcing steps 3–4 closes most of Qwen's gap, because its failures are unverified-completeness
omissions — not things a bigger context or a repo-map would fix. Cheap to prototype (a multi-phase prompt
or a verify-loop wrapper around the existing vanilla tools). This is the honest place to look, and it is a
different, simpler lever than everything navmap built.
