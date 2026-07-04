# Mechanical verifier — offline validation (review §4.2)

`mechanical-verifier.mjs` makes the **harness the skeptic**: it deterministically enumerates
what a draft answer's own citations are one hop away from in the substrate's reference
graph, and hands back the symbols the draft never mentions. No LLM judges anything. Built
against the failure class the whole project converged on — unverified completeness over
enumerable sets — and validated offline against every committed run before ever touching a GPU.

## Mechanism (all deterministic, all leak-free)

1. **Index** (ts-morph over the substrate, reusing `groundtruth/project.mjs`): every
   declaration whose name is in the public symbol dictionary → file, line, exported, and
   the dict-symbols referenced inside its body. 3,828 declarations, ~10s, cached JSON.
2. **Anchors**: dict symbols the answer cites, gated by document frequency (df ≤ 16 —
   the dictionary is bimodal: rubric-grade symbols sit at df 2–6, generic identifiers at
   30–190). A **prose guard** stops `grooming`/`intake`-style dict-words-that-are-English
   from carrying prose frequency as if it were code emphasis (only code-shaped names keep
   their occurrence counts).
3. **Candidates** = one-hop neighbourhood of the anchors: `body-ref` (inside a cited
   decl's body), `caller` (exported decl referencing cited anchors), `sibling` (module-level
   decl in a cited anchor's file). Hubs (df ≤ 48) may be *candidates* but organically-cited
   hubs never *expand*; a hub the verifier itself proposed and the caller folded back in
   does expand (that's how `createLibrarianStore → commitAll` chains).
4. **Rank** = answer-emphasis weighting: caller links sum over discussed anchors (missed
   orchestrators are the strongest signal), body-ref takes its best anchor, sibling counts
   half; tie-break by rarity. Cap 15.
5. **Fixpoint**: re-running with prior candidates assumed folded in (`--assume-cited`)
   reaches two-hop misses (whole missed branches: `applyIntakeJudgment → intakeInboxItem`).
   This is exactly the shape of the §5.B revise loop, so `evaluate` reports both.

No corpus, rubric, or question information enters candidate generation — only the answer
text, the dictionary, and the substrate. Nothing here can leak the required-symbol sets.

## Results over the 94 committed runs (their own recorded misses as ground truth)

| metric | round 1 | fixpoint (≤3) |
|---|---|---|
| gap-recall, all 122 recorded misses | 0.648 | **0.721** |
| excluding `put` (below) | 0.675 | **0.752** |

**Acid test — the five deterministic misses** (never hit by vanilla across all replicate
sessions; pooled-analysis.md §2). Catch rate over every committed run that missed them:

| qid / symbol | r1 | fixpoint |
|---|---|---|
| cur-1 `intakeInboxItem` | 4/11 | 8/11 |
| cur-1 `runCuration` | 7/11 | 10/11 |
| cur-3 `MUTATES_SOURCE` | 8/8 | 8/8 |
| cur-3 `touchesProtected` | 13/13 | 13/13 |
| mcp-5 `resolveAllowNoAuth` | 12/13 | 13/13 |

**Draft-level check** (the production insertion point — the four non-degenerate committed
phase-2 drafts from the forced-verify study): every enumeration-class missing symbol was
caught in round 1. On the exact cur-1 draft where Qwen-as-verifier emitted 7× CONFIRMED
(forced-verify.md §3), the mechanical verifier names all three provably-missing symbols —
`runCuration`, `intakeInboxItem`, `applyOperations` — in one pass. persist-1's draft is the
known 0-byte budget artifact: no citations → no anchors → empty gap list (correct null
behaviour; the arm must re-drive an empty draft before verifying, which it already does).

**Sensitivity** (no knife edges): cap 10/15/20/25 → fixpoint 0.705/0.721/0.762/0.754;
max-df 8/16/24 → 0.598/0.721/0.754. Defaults stay 15/16 — a 27B gets a shorter gap list to
check; flag-tune on the GPU if the revise phase proves attention-limited.

## Boundaries (measured, not hypothesised)

- **Dict gap**: persist-1's `put` is a required symbol that is NOT in symbol-dict.txt
  (0/5 caught, structurally impossible for any dictionary-based method). Left unfixed
  deliberately — changing the dict invalidates every committed score.
- **Different-neighbourhood misses**: `summarizeIssues` (0/10), `toolsForRole` (0/2),
  `curationContentFingerprint` (0/2) are referenced only by decls the answers never cite
  (e.g. `parseGroomingOutput`), so citation-anchored expansion cannot reach them. This is
  the predicted §3.2 boundary — "fixes enumeration questions, does nothing for genuinely
  inferential gaps" — now with a number: ~12% of recorded misses are of this class.
- **Rank starvation on medium hubs**: `commitAll` (0/4), `writeText` (0/3) surface only
  below the cap in crowded lists. Known, accepted at cap 15.

## Prediction for the GPU experiment (falsifiable, queued for Marvin)

Wired as the `verify-mech` arm: draft → mechanical gap list → grounded revise (×2). On the
hard-5 it should recover most of the never-hit pool (+0.147 max; verifier reaches ~4/5 of
those occurrences at fixpoint → expect **≈ +0.10 recall vs same-session vanilla**, i.e.
clearly outside the 0.08 noise floor), while leaving cur-6 (`summarizeIssues`-class)
untouched. If the model ignores a *concrete, file:line-referenced* gap list, that is a new
and different finding from the rubber-stamp result (attention/integration failure, not
skepticism failure) — either outcome is informative.
