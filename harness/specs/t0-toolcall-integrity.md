# T0 — Tool-call integrity audit + template fix

Parent: obsidian `2026-07-04-qwen-serious-work-ideation.md` (L0 layer) and
`2026-07-04-qwen36-tool-calling-template-failure.md`. Runs on Marvin, after the paused
model-generality sweep block and E1 complete (template changes create a new baseline epoch —
never mid-block).

## Objective

Determine whether the Qwen3.6 stock chat template's tool-call defect affects our serving
stack and harnesses; quantify per-harness damage; deploy a corrected template as a clean
epoch; verify the observed Pi/opencode crash class disappears.

## Success criteria (testable)

1. **Template path identified**: `GET /props` on the running 27B reports the active chat
   template and jinja state; recorded for stock config, and it is unambiguous which of
   {embedded-GGUF, --chat-template-file} × {jinja on/off} is live. (Today's config passes
   `--chat-template-kwargs` but NOT `--jinja` — llama.cpp docs say tool-use templates need
   `--jinja`; whether the current build auto-enables it is exactly what this determines.)
2. **Malformed-rate measured**: a scripted battery (25 tool-requiring prompts × 4 client
   paths: aisdk, pi, opencode, cc) reports, per (client × template) cell: % requests where
   (a) the response contained a well-formed `tool_calls` array, (b) raw `<tool_call>`/
   `<function=` text leaked into `content`, (c) the client errored/crashed. Fully
   unattended, one command, outputs a CSV + summary table.
3. **Fix deployed as an epoch**: corrected template (adapted from abysslover's
   `qwen35_chat_template.jinja`, verified against Qwen3.6-27B's metadata) lands in
   llama-swap-config as `--jinja --chat-template-file /models/templates/qwen36-fixed.jinja`
   (file placed under the existing `/mnt/shared/models` mount), in a commit that names the
   epoch boundary. Rollback = revert one commit.
4. **Crash class resolved**: on the stress battery (3× exposure of criterion 2), the fixed
   template produces zero client crashes and zero raw-XML leaks; any model-level flub
   (wrong args) is counted separately — this spec fixes the *channel*, not the model.
5. **Cross-harness confound bounded**: hard-5 recall re-measured for the worst-affected
   client under stock vs fixed (n=3, same session): if Δrecall > 0.08 (noise floor), the
   cross-harness table in CROSS-HARNESS-RESULTS.md gets a re-based epoch-2 column; if ≤
   0.08, the existing table stands and says so.

## Key decisions / grounded dependencies

- llama-server supports `--chat-template-file`; tool-use custom templates require `--jinja`
  (llama.cpp `tools/server/README.md` + `docs/function-calling.md`, retrieved 2026-07-04
  via context7 `/ggml-org/llama.cpp`).
- Corrected template source: `qwen35_chat_template.jinja` in
  github.com/abysslover/qwen36_tool_calling_failure (MIT; family template, README targets
  3.6). **Assumption to verify in task 2**: it matches Qwen3.6-27B's tokens/roles — diff
  against `llama-gguf` metadata dump of our GGUF before use; adapt, never blind-adopt.
- Thinking interaction: `preserve_thinking=true` + leading think-text is a known PEG-parser
  trigger (llama.cpp #20260). The battery runs with thinking ON (our real config); a
  thinking-OFF cell is included as a 1-variable diagnostic, not a proposed default.
- Committed AI-SDK eval runs show zero parse failures (1,149 clean tool-call finishes), so
  Phase-A/B results need no re-basing regardless of outcome; only cross-harness claims are
  in scope for re-measurement.

## Scope boundaries

- **In**: 27B only; llama.cpp/llama-swap path only; the four harnesses already in the eval.
- **Out**: fixing the model's argument-level mistakes; vLLM/other stacks; the 35B/122B
  (audit them opportunistically later with the same script); upstreaming the template
  (nice-to-have, separate).

## Open questions

- If `/props` shows jinja is already effectively on and the stock template parses cleanly
  server-side, the Pi crashes may be client-side strictness (llama.cpp #20198 arguments-
  as-object class) — the battery's per-client capture decides; the fix then targets the
  llama-swap build version instead of the template.

## Tasks (ordered)

- [ ] 1. Battery harness: `harness/toolcall/battery.mjs` — 25 tool-requiring prompts
      (grep/read/edit-shaped, over the pinned substrate), drives one client path end-to-end,
      classifies each response {well-formed | leaked-xml | client-error}, writes CSV.
      Accept: runs against the live 27B via aisdk path; classification verified by hand on
      5 sampled responses.
- [ ] 2. Template provenance: dump GGUF-embedded template + `/props`; adapt abysslover
      template to Qwen3.6-27B (diff tokens/roles; keep thinking blocks intact); store as
      `llama-swap-config:templates/qwen36-fixed.jinja`.
      Accept: rendered prompt for a 2-turn tool conversation is byte-identical to the
      stock rendering EXCEPT the tool-call format section; `llama-server --jinja
      --chat-template-file … /props` confirms it loaded.
- [ ] 3. Stock-template audit: battery × {aisdk, pi, opencode, cc} × thinking {on, off}.
      Accept: CSV + table committed under `harness/toolcall/runs/stock/`; Pi crash either
      reproduced (trace captured) or bounded (0/75 with config noted).
- [ ] 4. Fixed-template audit: same matrix on the fixed template (separate llama-swap model
      entry `Qwen3.6-27B-Q5-MTP-TP-FIXEDTPL` so both configs coexist).
      Accept: paired table stock-vs-fixed committed; criterion 4 evaluated.
- [ ] 5. Recall confound check: hard-5 × n=3 × {stock, fixed} on the worst-affected client
      (criterion 5 decision applied to CROSS-HARNESS-RESULTS.md).
      Accept: analyse-pooled.py section added or "stands, ≤ noise" note committed.
- [ ] 6. Epoch cut: llama-swap-config commit flips the default 27B entry to the fixed
      template; MARVIN-QUEUE.md and eval docs record the epoch date; old entry kept as
      `-STOCKTPL` for reproduction.
      Accept: `rtk proxy curl /props` (or plain curl) shows the fixed template on the
      default entry; a 10-prompt smoke is 10/10 well-formed.
