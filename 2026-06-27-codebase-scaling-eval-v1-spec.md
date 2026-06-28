---
title: "Codebase-Scaling Eval — E0 Probe Spec (pure-comprehension, navigation-led)"
date: 2026-06-27
status: spec v4 (E0 probe) — awaiting go to implement
type: spec
parent: "[[2026-06-27-codebase-scaling-eval-design]]"
note: "Spec kept locally per Jim's preference — not committed. Build code = a git repo on Marvin. Runs LOCALLY (local model; private repo never leaves the box)."
supersedes: "v1 (SWE-bench Lite) → v2 (the-librarian mechanical) → v3 (behavioural + authored tests) → v4 (E0 probe: pure-comprehension, navigation-led, compiler-as-oracle). v3's full-eval design is deferred behind the E0 gate (see 'Full eval, deferred')."
---

# E0 Probe — Can a 27B Navigate the-librarian, and Does Serena Help?

Child of [[2026-06-27-codebase-scaling-eval-design]] (step A). After two blind reviews, v1 is reduced to a **minimal go/no-go probe** that attacks the load-bearing unknown first and validates the oracle on real code, **before** any corpus, statistics, config, or open-source work.

## Decisions driving this version (27/06/2026)

1. **Proceed = minimal E0-first probe** (1–2 tasks), hard go/no-go gating the rest.
2. **Measure = pure comprehension, navigation-led, minimal coding.** Headline = **site recall + precision** against the compiler's authoritative reference set; the edit is trivial by design, so coding ability is not a confound.


## Objective

On `the-librarian` @ `22cb6b4`, for 1–2 **grep-hostile, high-fan-out** symbols, measure whether a local ~30B model (via opencode) can **rename/retag the symbol and update all-and-only its true references**, and whether **Serena** improves it over **vanilla** (and over a **placebo** tool arm). Read the traces. Decide **go/no-go** on the full programme.

## Task

- **Type:** a trivial, location-dependent edit — e.g. *"Rename the `X` exported from `packages/core/src/<f>.ts` (and only that `X` — there are other symbols named `X`) to `X2`, updating every reference."* The edit is mechanical; the difficulty is resolving **all and only** the real references.
- **Symbol selection:** at least one symbol that is **high fan-out** (many cross-package references) **and** grep-hostile (name collision and/or barrel re-export and/or aliased import). This is where semantic navigation should beat naive grep.
- **Instruction does not leak the sites.** Names the symbol by definition location + warns decoys exist; finding the references is the test.

## Oracle & metrics (compiler-only — no hidden tests)

- **Ground truth = the compiler's reference set** for the chosen symbol, produced by a ts-morph project built over **all package `src`** with a `@librarian/*`→`src` overlay; **cross-checked with ripgrep** and **hand-audited** (feasible for 1–2 symbols). Dynamic `import()` and `export *` barrels enumerated by hand.
- **Correctness gate = `pnpm -r build` then typecheck** (build-before-typecheck — consumers resolve `core` via built `dist`, so a missed/wrong rename only surfaces after a rebuild).
- **Headline metrics (graded):** **recall** = correctly-edited true refs / all true refs; **precision** = correctly-edited true refs / all sites the agent edited. Plus typecheck pass and outcome-class {green | type-fail | apply-fail | empty-patch | tampered}.
- **Operational:** llama-swap `/api/metrics` per request (input/output/cache tokens, t/s, duration); peak context = `max(input_tokens)`; external monotonic wall-clock; VRAM via `nvidia-smi`.

## Conditions

- **vanilla** (opencode + model, grep/read only) · **serena** (+ Serena MCP) · **placebo** (+ ~20 inert tool defs of comparable token size, to separate Serena's *context-overhead* penalty from its *navigation value* — Serena's real value = serena − placebo).

## Go/No-Go (the point of the probe)

**GO** (fund the full eval) if, on the grep-hostile task: the 27B demonstrably **issues and acts on** Serena's `find_referencing_symbols` calls, stays under the context cliff, and **serena beats vanilla on recall/precision** by a margin worth chasing. **NO-GO / reshape** if it can't drive Serena, if vanilla grep already ties it (task not grep-hostile enough, or tool adds nothing for this model), or if we can't produce a trustworthy ground-truth reference set.

## Scope

**In:** the-librarian @ `22cb6b4` (hardcoded), TS only; opencode; vanilla / serena / placebo; 1–2 grep-hostile high-fan-out rename tasks; ts-morph+ripgrep ground-truth with hand-audit; build-then-typecheck + recall/precision scorer; minimal telemetry; traces read by hand.

**Out (deferred behind the gate — see below):** the full task corpus; power analysis + pre-registration; behavioural/coding tasks; other harnesses; other tools; configurable-repo / framework-task-set split / open-source; dashboard.

## Key decisions (verified 27/06/2026)

- **Substrate:** the-librarian @ `22cb6b4`, TS-only; oracle = `pnpm -r build` + `pnpm -r run typecheck`. [the-librarian/package.json]
- **Ground truth:** ts-morph over all-package-`src` + `@librarian/*`→`src` overlay, **ripgrep cross-check + hand-audit**; build `dist` first (cross-package refs resolve via `dist`; `dist` is gitignored/absent on clean checkout). [verified against repo]
- **Harness (v5 — changed):** a **minimal Vercel AI SDK agentic loop** (own the loop, tools, telemetry), provider `@ai-sdk/openai-compatible` → llama-swap, model pinned to `marvin/Qwen3.6-27B-Q5-MTP-TP`, temp 0 / seed 42. Serena attached via the AI SDK MCP client. Base tools (all arms): read_file, edit_file, grep, list_dir. — chosen after opencode `run` proved to deadlock at `init` with a curated MCP config (see v5 note). opencode/pi/Claude-Code become rows in the deferred cross-harness matrix.
- **Tool:** Serena via opencode `mcp` block, `serena start-mcp-server --project <checkout>`; index once at `22cb6b4`. — https://github.com/oraios/serena
- **Patch capture:** `git -C <sandbox> diff` (tracked vs HEAD); **fail run if diff touches any non-source/guarded path**; verify `git apply --check` on a fresh checkout.
- **Telemetry:** llama-swap `/api/metrics` (1000-entry buffer); serial execution; external wall-clock. — https://github.com/mostlygeek/llama-swap
- **Model:** Qwen3.6-27B-UD (Q5_K_XL) via llama-swap → llama.cpp on Marvin — [[Current Local Model Set]]. Confirm exact HF repo + quant + llama-swap id (SKU naming) in P2.

## Carried controls / confounds

- **Determinism:** confirm llama.cpp seed/temperature exposure via llama-swap *before* trusting reruns; pick temp 0 (greedy) for a clean capability read or temp>0 with more runs — decide at P2.
- **Serena context overhead:** the placebo arm is the control (not "record and interpret").
- **Single-tenant:** nothing else hits Marvin during a run.
- **Completion/hang:** timeout + event-stream parse + non-empty-diff (known opencode premature-exit issue).

---

## Tasks (ordered; the ground-truth risk is attacked early)

- [ ] **P1 — Baseline green + build-before-typecheck.** Clean checkout @ `22cb6b4`; `pnpm install`; `pnpm -r build`; `pnpm -r run typecheck`.
      **Accept:** all green in the Marvin sandbox; confirm typecheck is meaningful only after a build.
- [ ] **P2 — Model endpoint + metrics + determinism.** Qwen3.6-27B via llama-swap `/v1`; confirm id/quant; test call appears in `/api/metrics`; confirm seed/temperature controls.
      **Accept:** completion returned; matching `/api/metrics` entry with token fields; decided + recorded sampling config.
- [ ] **P3 — opencode hardened headless.** baseURL = llama-swap; small-model pinned; non-local providers disabled; timeout + completion detection + non-empty-diff.
      **Accept:** trivial scratch task completes on the local model; **zero** non-local calls; induced hang is killed.
- [ ] **P4 — Serena attach + index.** `mcp` block; index the-librarian once at base; tool calls fire under `opencode run`.
      **Accept:** logs show Serena `find_referencing_symbols` returning real results on a trivial query.
- [ ] **P5 — Ground-truth reference set (THE central risk).** ts-morph (all-`src` + overlay) enumerates references for 1–2 grep-hostile high-fan-out symbols; **ripgrep cross-check + hand-audit**; reconcile dynamic-import/barrel cases.
      **Accept:** for each chosen symbol, the compiler set and the hand-audited set **agree exactly** (every disagreement explained); a *reference rename solution* built from that set **builds + typechecks green** (proves the set is complete and correct).
- [ ] **P6 — Scorer.** Apply diff → build + typecheck + recall/precision vs the reference set + outcome-class + tamper guard.
      **Accept:** scores the reference solution as recall=1.0 / precision=1.0 / green; a deliberately site-omitted diff as recall<1.0 + type-fail; a decoy-edited diff as precision<1.0 (proves recall/precision are real, leak-proof signals).
- [ ] **P7 — E0 run + read (the probe).** Run vanilla / serena / placebo on the task(s), serial; capture diffs + telemetry; compute recall/precision/typecheck; **read the traces**.
      **Accept:** a short write-up: per-condition recall/precision/typecheck + cost; a qualitative read of whether the 27B drives Serena sensibly and stays under the cliff; and an explicit **GO / NO-GO** with reasoning.

---

## Full eval, deferred (gated on a GO)

If E0 passes, scale up with the v3 design **plus the review's fixes** (all currently OUT of scope):
- **Corpus & power:** task count from a power/MDE calc (a plausible Serena effect is small, so n matters); fan-out as a **continuous covariate** in a mixed-effects model (task = random effect), not 3–4-per-tier bins; N≥5 or N justified from P7's observed variance; **pre-register** the frozen task set + endpoint + analysis before runs.
- **Methodology:** keep the placebo arm; author tasks to a difficulty spec *blind to Serena's strengths*; pre-commit grep-hostile as a falsifiable contrast (Serena should help *more* there).
- **Cross-harness:** the real signal — add pi / Claude Code / Hermes; AI SDK 7 `HarnessAgent` is the candidate uniform launcher.
- **Generalisation/OSS:** configurable repo/ref + framework/task-set split + open-source, validated once a *second* repo shows where the seams are.
- **(Optional, separate axis):** a *comprehension-gated coding* variant (behavioural tasks with hidden test_patch à la SWE-bench) — only if we explicitly want to measure execution too; kept distinct from the pure-comprehension headline.

## Revision history

- **v5 (27/06/2026) — harness pivot opencode → Vercel AI SDK.** During P3/P4 build, `opencode run` (headless) was found to **deadlock at `init`** whenever a curated Serena MCP config is present (reproduced across stdio/remote/serve+attach, isolated and non-isolated; a `.serena/` dir in the workdir is a second independent trigger). opencode's TUI + the user's *full* global config work, but the curated/hermetic config needed for a clean eval does not, and opencode's ~10k-token system prompt + own toolset were always a confound for measuring Serena's marginal value. Decision: build E0 on a **minimal AI SDK agentic loop** we fully control (clean treatment isolation, exact telemetry/determinism, trivial placebo tool-count control). This is also the planned cross-harness matrix driver, so it is not throwaway. P1/P2/P5 unaffected; P3/P4 rebuilt on the AI SDK; opencode becomes a future matrix row. Determinism (temp0/seed42) and metrics (`/api/metrics`) and the substrate-baseline work (AGENTS.md/CLAUDE.md removed @ `9511699`) all carry over.
- **v4 (27/06/2026):** After a 2nd blind review (which verified, against the real repo, that authored tests would leak, ts-morph would under-count cross-package refs, and behavioural tasks reintroduced a coding confound), reduced v1 to a **minimal E0 probe** and switched to **pure-comprehension/navigation-led** measurement. Compiler-as-oracle (recall/precision + build-then-typecheck) removes hidden tests entirely; trivial edits remove the coding confound; ground-truth reference accuracy is named as the central risk and attacked first (P5). Full eval + all heavier methodology deferred behind the go/no-go.
- **v3:** behavioural tasks + authored tests + configurable/OSS (superseded). **v2:** the-librarian mechanical edits. **v1:** SWE-bench Lite (dropped after 1st blind review).

## Handoff

On go, hand P1→P7 to `sdlc-implement` (test-first slices). P5 (ground-truth accuracy) and P7 (the go/no-go read) are the load-bearing steps; P6 must pass before P7's numbers mean anything. Decisions/scope change → update this spec first.
