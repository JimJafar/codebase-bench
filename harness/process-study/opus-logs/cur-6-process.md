# Process log — cur-6

## Tools used (counts approximate)
- **Bash**: 3 calls. (1) `find` to list all non-node_modules `.ts` files; (2) `grep -rniE "groom"` to find grooming files; (3) `grep -rniE "redact|secret"` scoped to `packages/core/src` to map every mention; plus a trivial `mkdir` for the output dir. I used `grep`/`find` via Bash rather than a dedicated Grep tool.
- **Read** (whole-file, ranged=0): 5 files read in full — `grooming-redaction.ts`, `grooming-validate.ts`, `grooming-evidence.ts`, `grooming-worker.ts`, `grooming-output.ts`, `grooming-apply.ts`, `grooming-fingerprint.ts`. (That is 7 whole-file reads.) No ranged reads; these files are small (100–400 lines) so whole-file was cheaper than guessing ranges, and I wanted the header comments which carry the design rationale.
- **Write**: 2 (the answer + this log).
- No Glob, no re-reads, no sub-agents.

## Did I survey structure first, or dive in?
Surveyed first, briefly. The `find` gave me the monorepo shape (packages/core, mcp-server, dashboard, etc.). The `grep "groom"` immediately concentrated the relevant code in `packages/core/src/grooming-*.ts`, so I did not need to wander. The second grep (`redact|secret` in core/src) was the key move: it printed the exact lines where `redactSecrets` is imported/called across evidence, fingerprint, worker, validate, apply — which effectively drew the layer map before I opened a single file.

## Whole files vs ranges; re-reads
All whole-file. No re-reads were needed because I batched the reads in two parallel groups (evidence+worker together, output+apply together) after the grep told me which files mattered, and each file was self-contained enough on one pass. The header comment blocks (especially in `grooming-redaction.ts` lines 4-7 and `grooming-validate.ts` lines 1-15) answered the "why" directly, so I didn't have to reconstruct intent.

## Tracing call chains across files
Yes, followed the pipeline end to end:
- `runCuration` (worker) → `gatherMemoryEvidence` (evidence) → `toItem`/`toTombstone` → `redact` → `redactSecrets` (redaction).
- worker → `parseGroomingOutput`/`summarizeIssues` (output) → `validateOperations`/`validateOne` (validate) → `textHasSecret` → `redactSecrets`.
- worker → `applyOperations` (apply) → `record`/`operationPayload`/`provenance` → `redactSecrets`.
- Cross-file: `curationContentFingerprint`/`curationNormalizedTitle` (fingerprint) are called by BOTH `toTombstone` (gather) and `matchesTombstone` (validate), which I confirmed by reading fingerprint.ts last to verify the redact-then-fingerprint contract. Depth: ~4 hops from worker down to the leaf `redactSecrets`.

## Verification
- Confirmed the two "opposite direction" claims against code, not memory: gather redaction operates on `rec.title/rec.body` from the store (egress), while `validateOne` check #4 operates on `op.memory`/`op.patch` i.e. the parsed LLM output (ingress). The types differ (`GroomingMemoryRecord` vs `GroomingMemoryInput`/`GroomingMemoryPatch`), which independently corroborates they are different data.
- Confirmed the "reject not redact" claim: `validateOne` returns `reject("contains secret-looking material")` (a discard) whereas gather/apply call `redactSecrets(...).redacted` (a transform). The `applyOperations` reject branch (line 102) records an EMPTY payload `{}`, so a secret op's content truly never persists — verified by reading the branch, not assuming.
- Confirmed every symbol I cite exists at the file/line I cite (I read each file fully, so line references like output.ts summarizeIssues 155-170, validate.ts 134-138, apply.ts 102/347-365 are grounded).
- The redaction "too late at output time" rationale is a direct quote from `grooming-redaction.ts` header, not my inference.

## Iteration / hypothesis revision
Initial hypothesis after the first grep was the simple two-layer story: "redact at gather, reject at validate." Reading the files expanded it to SIX touchpoints — I had not anticipated (a) the fingerprint redact-then-fingerprint contract, (b) `computeInputHash` redacting the admin addendum, (c) `summarizeIssues` avoiding echoing possibly-secret key text into the audit reason, or (d) the apply-layer's redaction of rationale + payload-dropping. I folded those in rather than overstating them as the "main" answer; the question's core "why gather AND validate" still hinges on layers 1 and 5.

## Uncertainty and how resolved
- Was momentarily unsure whether tombstone BODIES get emitted (a secret-exposure risk). Resolved by reading `toTombstone`: the body is only fingerprinted via `curationContentFingerprint`, never placed on `TombstoneItem` — confirmed by the interface having no body field.
- Was unsure if validation's secret check covered tags/applies_to or just title/body. Resolved by reading `memoryHasSecret`/`patchHasSecret` — they include `tags` and `applies_to`, so I stated that precisely rather than hedging.
- No contradictions to reconcile; the header comments and code agreed throughout, so no hedging was needed in the final answer.
