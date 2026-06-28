---
title: "E0 Probe — Results & GO/NO-GO"
date: 2026-06-28
status: complete (5/6 runs; probe killed during placebo rep 2, signal unambiguous)
parent: "[[2026-06-27-codebase-scaling-eval-v1-spec]]"
---

# E0 Probe — Can a 27B navigate the-librarian, and does Serena help?

**Verdict: NO-GO on the current configuration — Serena *hurt*. But the failure is specific, verified, and fixable, so the correct next step is RESHAPE, not abandon.** The probe did exactly its job: it caught a fatal-for-now interaction before any full-eval spend.

## Setup
- Substrate: the-librarian @ `9511699` (= `22cb6b4` minus AGENTS.md/CLAUDE.md). Task: rename the exported `redactSecrets` (defined in `packages/core/src/grooming-redaction.ts`) → `redactSecrets2`, all-and-only its 46 true references. Decoy: a *different* `redactSecrets` in installer-cli (must not touch).
- Harness: minimal Vercel AI SDK loop (model `Qwen3.6-27B-Q5-MTP-TP`, temp 0/seed 42). Arms: **vanilla** (read/edit/grep/list) · **serena** (+ Serena LSP nav tools) · **placebo** (+ 6 inert "index" tools). Headline metric = occurrence-based recall/precision vs the ts-morph ground truth; secondary = build+typecheck.

## Results (robust recall; 5/6 runs, temp-0 deterministic across reps)

| arm | outcome | recall | precision | build | steps | wall | serena calls |
|-----|---------|--------|-----------|-------|-------|------|--------------|
| vanilla-1 | **green** | **1.00** | 0.979 | 0 | 23 | 5.0m | — |
| vanilla-2 | **green** | **1.00** | 0.979 | 0 | 25 | 6.7m | — |
| serena-1 | **type-fail** | **0.59** | 1.00 | ❌2 | 17 | 4.9m | 1 |
| serena-2 | **type-fail** | **0.59** | 1.00 | ❌2 | 14 | 3.7m | 1 |
| placebo-1 | **green** | **1.00** | 0.979 | 0 | 25 | 7.2m | — |

**vanilla ≈ placebo (both recall 1.0, green). serena is strictly worse (recall 0.59, build red), both reps.** serena − placebo is strongly **negative**.

## Why Serena hurt — verified mechanism
Serena's `find_referencing_symbols(redactSecrets)` on the clean baseline returns **11 files, all `packages/core/src`**, and **misses**:
- **`packages/mcp-server/src/http/transcript-intake.ts`** — the cross-package consumer (2 real refs);
- **`packages/core/tests/grooming-redaction.test.ts`** — all 17 test refs.

Root cause: the-librarian has **no TS project references / root tsconfig**; cross-package imports resolve through built `dist/*.d.ts`, not source, so the TS language server (and thus Serena) never connects mcp-server's usage to the core *source* definition. Tests are likewise outside the LSP's reference graph. *(This is the very cross-package gap the P5 review flagged for ts-morph — our ground truth dodged it with a `@librarian/*`→src overlay; Serena's stock LSP does not.)*

The behavioural half: the **27B called Serena exactly once, trusted the (incomplete) result as authoritative, renamed those 11 files, and stopped early** (14–17 steps vs vanilla's 23–25) — leaving mcp-server unrenamed (build red) and every test ref untouched. Vanilla/placebo used **grep**, which is module-resolution-agnostic, kept searching, and found *everything* — including the cross-package and test refs.

So the tool didn't just fail to help; it **replaced a complete search (grep) with an incomplete one (LSP) that the small model over-trusted.**

## What this says about the original hypothesis
The hypothesis was "context window is the limiter; semantic tools help a 27B parse a big codebase." This probe says: for this task, **the 27B + grep was not context-limited at all — it completed a 46-site, cross-package, decoy-bearing rename perfectly.** The semantic tool *underperformed grep* because of substrate structure + model over-trust. Before "do tools help," we have to ensure the tool's view is actually complete and the model doesn't stop on first answer.

## Reshape directions (if pursued)
1. **Give Serena a fair shot:** add TS project references / root tsconfig (or point Serena at a properly-wired project) so `find_referencing_symbols` is complete cross-package + tests. Re-run. This is the single most important fix — the current result mostly indicts the *substrate*, not Serena.
2. **Pick a genuinely grep-hostile task:** redactSecrets was greppable (reads disambiguated the decoy; the decoy lived in an obviously different package). Need a symbol where grep's false positives actively *mislead* edits (true in-file name collisions / heavy aliasing) — searchReferences (already ground-truthed) is the candidate.
3. **Study the over-trust/early-stop** directly — it's a real small-model + tool finding; a "verify completeness" nudge would help but contaminates the clean treatment measurement, so keep it as a separate arm.
4. **Harness:** capture tool *results* (not just call args) — I had to reverse-engineer Serena's output post-hoc. Add for the full eval.

## Confidence / caveats
- N=2/arm (1 placebo), but temp-0 determinism made reps near-identical, and the mechanism is independently verified by a direct Serena query — the direction is not noise.
- Probe was killed during placebo rep 2 (substrate was left dirty; reset to baseline `9511699`, clean).
- vanilla/placebo precision 0.979 = one over-rename of a `redactSecrets` mention in the test file (string/extra occurrence); immaterial.
