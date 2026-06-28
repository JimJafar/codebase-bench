# Cross-harness comprehension Q&A — "do harnesses help?"

Same local model (`Qwen3.6-27B-Q5-MTP-TP` on llama-swap @ :8033, temp 0), same substrate
(the-librarian @ `feat/ts-project-references`, `/tmp/e0/librarian-refs`), same 5 "hard-tail"
comprehension questions (`cur-1 cur-3 cur-6 mcp-5 persist-1`), same task framing (`qa/qa-system.txt`),
same scorer (`qa/score-answer.mjs`: occurrence-based recall/precision over code-grounded symbols).
Three harnesses drive the model **vanilla** (no nav tools) vs **+Serena** (LSP symbol MCP).

All harnesses run **hermetically** — isolated `HOME` so none of Jim's installed skills/plugins/agents
leak in (this was essential: without it opencode loaded 20 skills, bloating context and stalling).
Telemetry is apples-to-apples: peak context (`input+cache` high-water) and compute (fresh prefill)
from llama-swap `/api/metrics`, not each harness's own accounting.

## Means (n=5 hard-tail questions) — all four harnesses

| harness  | recall van | recall serena | Δrecall | prec van | prec serena | ctx van | ctx serena | ctx Δ% |
|----------|-----------|---------------|---------|----------|-------------|---------|------------|--------|
| aisdk    | 0.736     | 0.740         | +0.004  | 0.110    | 0.114       | 31995   | 38837      | +21.4% |
| opencode | 0.702     | 0.758         | +0.056  | 0.130    | 0.130       | 35191   | 45017      | +27.9% |
| cc       | 0.787     | 0.860         | +0.073  | 0.105    | 0.108       | 47486   | 61385      | +29.3% |
| pi       | **0.831** | 0.713         | −0.118* | 0.108    | 0.102       | **23412** | 25514    | +9.0%  |

(aisdk = minimal Vercel AI SDK loop; opencode = `opencode run --pure`; cc = `claude -p`;
pi = `pi -p --mode json`. *Pi Δrecall is noise — see read #2. Per-question recall via `compare.py`.)

## Read

1. **Harness choice DOES move vanilla comprehension — more than any tool does.** Same model, same
   questions, no nav tooling: **Pi 0.831 > CC 0.787 > aisdk 0.736 > opencode 0.702** — a 0.13 spread,
   larger than any Serena effect below. The harness's own scaffolding (system prompt, tool ergonomics,
   context management) is the bigger lever for a 27B than bolting on a semantic nav tool.

2. **Serena gives no clear, large win in ANY harness, and the model under-uses it everywhere.**
   Δrecall: +0.004 (aisdk) → +0.056 (opencode) → +0.073 (cc) → **−0.118 (pi)**. Where Serena is exposed
   as *named tools the model will actually call* (opencode/cc), it nudges recall up slightly, and the
   nudge grows with harness quality. In **Pi the model NEVER invoked the `mcp` proxy in any of the 10
   runs** — every run was read/grep/find/ls/bash — so Pi's "serena" arm is *vanilla + an unused tool*
   and its −0.118 is pure run-to-run nondeterminism, not a Serena effect. Net: a capable 27B navigates
   with grep+read+shell and rarely reaches for the semantic tool; when surfaced behind a generic proxy
   it ignores it entirely. **The "Serena is not the lever" verdict holds across all four harnesses.**

3. **Serena's context tax comes from tool-def injection, and a lean proxy avoids it.** opencode/cc/aisdk
   inject ~20 Serena tool-defs upfront → **+21–29% context**, robustly. Pi's `pi-mcp-adapter` is a
   ~200-token single proxy with on-demand discovery → only **+9%** (and that unused). This is the
   phase-B hypothesis demonstrated in the wild: *you can carry Serena for almost no context if you front
   it with a lean proxy* — but here that frugality also meant the model never discovered/used it, so it
   bought no recall either. The open phase-B question becomes: a lean pointer-returning layer the model
   WILL reach for.

4. **Pi is the efficiency winner: highest vanilla recall (0.831) at the LOWEST context (23K).**
   CC gets 0.787 but at 47K (2× Pi). Pi's aggressive compaction (keepRecentTokens 20000) + lean tooling
   make it the best comprehension-per-token harness on this corpus. CC trades the most context for its
   (strong) recall; opencode is the laggard on both axes.

## Wall time & throughput (mean over the 10 runs/harness)

| harness  | wall/run | peak ctx | output tok | model reqs |
|----------|----------|----------|------------|------------|
| pi       | **99 s** | 23–26K   | ~2.9K      | ~8         |
| aisdk    | 114 s    | 32–39K   | ~3.1K      | ~7         |
| opencode | 133 s    | 35–45K   | ~5.2K      | ~7         |
| cc       | 197 s    | 47–61K   | ~3.9K      | ~7         |

Pi is fastest *and* leanest; CC slowest and heaviest (its larger context = more prefill per turn).
The single GPU slot is serial, so wall time ≈ prefill+decode of each turn end-to-end.

## Full per-run data
`harness/all-runs.csv` (+ `.json`) — every run × {recall, precision, cited/required, peak_ctx,
compute_tokens, output_tokens, model_reqs, tool_calls, wall_ms, rc}, built by `harness/consolidate.py`
from each harness's native artifacts (aisdk `metrics.json`/`usage.json`/`wall_ms.txt`; oc/cc/pi
`telemetry.json` + `opencode.log`/`raw.json`/`events.ndjson` for timing). Raw transcripts, tool-call
logs, and event streams are kept under each `runs/<qid>-<arm>/`.

## Noise floor (measured, not assumed)
The model is **not bitwise-deterministic run-to-run** — the tensor-parallel llama.cpp build varies, so
an early token can diverge and send the whole greedy investigation path a different way. Measured on
cur-1 (4 runs, see `pi/runs/noise-floor/`): **vanilla 0.667/0.667, serena 0.444/0.667** — 3 of 4 land at
0.667 regardless of arm, one serena draw hit 0.444. Per-question recall can swing ~0.2 between
identical-config runs. **Consequence for n=5 means:**
- **Within the noise floor (do NOT over-read):** the Serena recall deltas (+0.004 → +0.073, and Pi's
  −0.118), and fine vanilla-recall gaps between adjacent harnesses. Pi's −0.118 in particular is a few
  unlucky single draws (Serena was never invoked in any Pi run, so its arms run identical tools).
- **Robust (survive the noise):** Serena's **+21–29% context tax**; **Pi's 2× context efficiency**; the
  **model under-using Serena** in every harness (behavioural, not score-based); and the **0.13
  vanilla-recall ranking spread** (larger than per-question noise once averaged over 5 Q, though still
  n=5 — directional).

## Caveats
- n=5, single model, cross-harness runs are not bitwise-deterministic (different system prompts, tool
  orderings, context management). Treat small means as directional; the +context-tax and efficiency
  gaps as solid. A fuller noise-floor (3 reps × all questions × all harnesses) would put real error bars
  on the means — deferred; the cur-1 reps already show the small deltas are not load-bearing.
- All runs sit at 30–75K context — below the ~128K degradation cliff. This is the navigation verdict at
  moderate context, not a context-survival test.
- opencode quirk neutralised: opencode runs the agent against a project *snapshot*, so an absolute/dir
  path arg to grep resolves "external" and is auto-rejected (failing every search → recall 0). A one-line
  prompt hint ("use relative paths") fixes it; applied identically to all opencode arms.
- Pi serena arm surfaces Serena via the `pi-mcp-adapter` generic `mcp` proxy (not named tools), and the
  model never invoked it — so Pi's serena column reflects "lean proxy present but unused", not "Serena
  applied". Don't read Pi's −0.118 as Serena hurting; it's vanilla variance.

## Repro
```
# opencode:    harness/oc/run-qa-oc.sh   (hermetic HOME+XDG, --pure)
# claude code: harness/cc/run-qa-cc.sh   (hermetic HOME, --setting-sources project, --strict-mcp-config)
# pi:          harness/pi/setup-pi.sh && harness/pi/run-qa-pi.sh   (hermetic PI_CODING_AGENT_DIR, pi-mcp-adapter)
# compare:     python3 harness/compare.py aisdk=harness/aisdk/runs/qa-hard opencode=harness/oc/runs/qa cc=harness/cc/runs/qa pi=harness/pi/runs/qa
```
