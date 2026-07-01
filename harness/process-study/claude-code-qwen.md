# Does Claude Code's harness make Qwen behave like Opus? — No (mostly capability, not instruction)

Test of the hypothesis: *"the Qwen↔Opus gap on these tasks is purely instruction (Claude Code's system
prompt + agent loop), not model capability."* Method: run the SAME 5 questions with **Claude Code as the
harness but Qwen as the model** — `claude -p` headless, pointed at llama-swap's Anthropic `/v1/messages`
endpoint (`ANTHROPIC_BASE_URL=http://localhost:8033`, `ANTHROPIC_MODEL=Qwen3.6-27B-Q5-MTP-TP`),
`--append-system-prompt qa/qa-system.txt` so the task framing matches the other arms. Claude Code's own
(large, agentic) system prompt + tool loop + sub-agent Task tool are the isolated new variable.

## Recall — three-way

| qid       | AI-SDK Qwen | **CC + Qwen** | Opus |
|-----------|-------------|---------------|------|
| cur-1     | 0.556 | 0.556 | 0.667 |
| cur-3     | 0.778 | 0.889 | 1.000 |
| cur-6     | 1.000 | 0.833 | 1.000 |
| mcp-5     | 0.800 | 0.800 | 0.800 |
| persist-1 | 0.800 | 0.800 | 1.000 |
| **mean**  | **0.787** | **0.776** | **0.893** |

**CC+Qwen (0.776) ≈ AI-SDK Qwen (0.787), and both well below Opus (0.893).** Claude Code's harness did
NOT close the gap — the change is within noise (cur-3 up, cur-6 down, rest flat).

## Process — the satisficing signature survived the harness swap

- **Still no verification/iteration.** Zero re-reads on all 5 (same as the minimal harness). Bash calls
  were `find | grep -l` for *locating* files, never the verify-the-negative / re-grep-for-completeness
  moves Opus made. No hypothesis revision.
- **Still satisfices.** On 3/5 the final answer still opens with the tell — *"Now I have everything I
  need / the complete answer"* — then commits.
- **Even given Claude Code's decomposition machinery, no gain.** On mcp-5, Qwen-under-Claude-Code spawned
  **3 of Claude Code's own sub-agents** ("Explore HTTP layer and auth") — the exact delegation structure —
  and still scored 0.800, same as bare Qwen.
- What DID change: slightly richer *narration* (it announced a plan, and on cur-1 "checked the test files
  to confirm edge cases"). The choreography looked more agentic; the epistemics did not.

## Verdict

**The gap is substantially model capability, not merely instruction.** Wrapping Qwen in Claude Code's
full system prompt + agent loop + sub-agent tool leaves it statistically where it was (0.776 vs 0.787)
and well short of Opus (0.893). The distinctive Opus behaviors — disbelieve the first draft, verify
claims (including negatives) against the code, re-grep to confirm an enumeration is exhaustive, revise the
hypothesis — did not transfer just from being harnessed like Opus. Qwen keeps satisficing.

**Caveats / nuance:**
- Instruction isn't *nothing*: cur-3 improved, and narration got more structured. But the aggregate is a wash.
- This tests *ambient, general* agentic instruction (Claude Code's prompt). A **stronger, explicit
  verify/iterate scaffold** — decompose→draft→verify-each-claim-and-completeness-against-code→iterate,
  with the verification step *mandatory and checked* — is a harder forcing than Claude Code applies, and
  is the remaining open lever (see opus-vs-qwen.md). This result only refutes "Claude Code's system prompt
  alone closes it," not "no instruction could."
- n=1 per cell; the recall metric is a lossy symbol-recall proxy. Directional.

Traces: `/tmp/e0/cc-qwen/*.jsonl` (not committed — large); answers scored via `qa/score-answer.mjs`.
