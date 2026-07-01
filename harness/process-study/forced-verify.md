# Forced-verification scaffold — you can force the phases, but not the skepticism

Built the `verify` arm (run-arm.mjs `runVerifyScaffold`): the harness MECHANICALLY drives Qwen through
the loop Opus runs and Qwen skips — **decompose → draft → skeptical verify-against-code (mandatory, incl.
exhaustiveness/negative checks) → revise → (repeat ≤2)**. The model cannot satisfice past the draft; the
verify+revise phases always run. Same model/tools/scorer/substrate as vanilla — only the process differs.

## Recall — four-way (n=1 per cell)

| qid       | AI-SDK Qwen | CC+Qwen | Opus  | **VERIFY** |
|-----------|-------------|---------|-------|------------|
| cur-1     | 0.556 | 0.556 | 0.667 | **0.667** |
| cur-3     | 0.778 | 0.889 | 1.000 | **1.000** |
| cur-6     | 1.000 | 0.833 | 1.000 | **0.833** |
| mcp-5     | 0.800 | 0.800 | 0.800 | **0.800** |
| persist-1 | 0.800 | 0.800 | 1.000 | **0.600*** |
| **mean**  | **0.787** | **0.776** | **0.893** | **0.780** |

*persist-1's phase-2 draft came out empty (the broad question exhausted the 14-step draft budget on tool
calls before emitting prose); revise rebuilt it to 0.600. Noisy cell.

## What actually happened (per-phase forensics)

**1. The mean is flat (0.780 ≈ 0.787). But the phases tell the real story.**

**2. The only lift came from DECOMPOSE, and it landed at the DRAFT stage — not verify/revise.**
Draft (phase 2) recall == final recall on 4/5 (cur-1 0.667, cur-3 1.0, cur-6 0.833, mcp-5 0.8). The
phase-1 checklist ("list every distinct thing a complete answer must contain; mark [EXHAUSTIVE] parts")
made Qwen's *draft* more complete on its two weakest questions — cur-1 0.556→0.667 and cur-3 0.778→1.000,
**both up to Opus's level.** But the checklist-constrained draft was *worse* than bare Qwen's freeform
answer on the one it already aced (cur-6 1.0→0.833). Net over the corpus: a wash.

**3. THE KEY FINDING — the VERIFY phase is inert, because Qwen-as-verifier satisfices too.**
Across all 5 questions and every verify round, the verifier emitted **zero** INCOMPLETE / WRONG / missing
verdicts — it marked everything CONFIRMED (e.g. cur-1: 7×CONFIRMED) **even when the answer was provably
missing required symbols** (cur-1 never named `runCuration`/`applyOperations`/`intakeInboxItem`; the
verifier "confirmed" it anyway). Forcing a verification *phase* structurally does nothing, because Qwen
executes verification the same way it executes solving: it confirms rather than skeptically hunting for
gaps. **The satisficing is intrinsic to the model and reappears in whatever role you put it in.**

## Conclusion — this closes the instruction-vs-capability question

Three independent interventions now agree the gap is **capability, not instruction/structure**:
- Claude Code's full agentic system prompt on Qwen → no change (0.776).
- A harness that *forces* the verify/iterate phases → no net change (0.780), because the forced verifier
  rubber-stamps.
- Only DECOMPOSE (a mechanical checklist) moved anything, and only by making the *draft* more complete —
  it never engaged the model's (absent) self-skepticism.

You cannot get verify/iterate behaviour out of Qwen by instruction OR by structural forcing: put it in the
verifier seat and it satisfices there too.

## The constructive path (next lever)

Since the model can't be the skeptic, **make the HARNESS the skeptic for enumerable claims** —
deterministic, not LLM. Qwen's failures are "unverified completeness" over *grep-able* sets: every `case`
in a switch, every `reject("…")` reason, every storage backend, every call site. The harness can:
1. From the draft, extract the [EXHAUSTIVE] targets the checklist named.
2. Mechanically enumerate the true set (`grep` all `case`/`reject(`/subclasses/backends) and DIFF against
   what the draft cited.
3. Hand Qwen the concrete missing items to fold in (revise becomes additive + grounded in a real gap list).

This plays exactly to the diagnosis (completeness misses on enumerable things) and routes around the thing
Qwen can't do (be skeptical). Alternative: an Opus-verifier-over-Qwen-draft hybrid — but that needs the
frontier model in the loop, which defeats the "cheap local" goal; the mechanical verifier does not.

Caveats: n=1 per cell; lossy symbol-recall scorer; persist-1 draft malfunctioned. Directional, but the
verifier-rubber-stamp finding is categorical (0 gap-verdicts across 5 questions).
