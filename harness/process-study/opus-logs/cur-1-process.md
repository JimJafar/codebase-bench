# Process log — cur-1 (the curator across intake and grooming)

## Tools used (counts approximate)
- **Bash**: ~5 calls. Two were structural/discovery `find` + `grep -l` over `*.ts` to map the repo and locate every file mentioning `curator`. Two more were targeted `grep -n` for the load-bearing symbols (`validateOperations`, `decideApplication`) and for the operation schema names inside `grooming-output.ts`. One `mkdir` for the output dir. I deliberately used `grep`/`find` via Bash for discovery (not for reading file bodies).
- **Read (ranged)**: 1 call — `grooming-apply.ts` offset 90, limit 120 (I only needed the apply loop + `applyOp`/`proposeOp`, not the file header/imports).
- **Read (whole-file)**: 5 calls — `schemas/memory.ts`, `curator-apply-policy.ts`, `grooming-validate.ts`, `grooming-output.ts` (limited to 105 lines, which is essentially the whole schema section), `intake/judge.ts`, `intake/apply.ts`, `curator-prompt.ts`. (That's the meat of the answer; each of these is short and every part was relevant, so whole-file was justified.)
- **Grep tool / Glob tool**: 0 — I used Bash `grep`/`find` instead, batching independent discovery calls in single messages.
- **Write**: 2 (answer + this log).
- No re-reads were necessary; I read each file once.

## Did I survey first or dive in?
Surveyed first. Opening move was a single Bash message with two parallel commands: (1) a repo `find`/`ls` to see the monorepo layout (packages/core, mcp-server, intake-eval, dashboard, pi), and (2) a `grep -l curator` to see where the concept lives. The grep immediately revealed the `packages/core/src` cluster: `curator-apply-policy.ts`, `curator-prompt.ts`, `grooming-*.ts`, `intake/*`. That told me the answer was almost entirely in `packages/core/src`, so I never needed the other packages.

## How I located the relevant files
The question named three concrete symbols — operation types, `validateOperations`, `decideApplication`. I grepped those two function names directly; the hits pinned `decideApplication` to `curator-apply-policy.ts` (definition) with call sites in `intake/apply.ts` and `grooming-apply.ts`, and `validateOperations` to `grooming-validate.ts`. That gave me the spine of the trace in one grep. A second grep for `Schema`/`operation` inside `grooming-output.ts` confirmed the six grooming operation schemas before I even opened the file.

## Whole files vs. targeted ranges
Mostly whole files, because the relevant modules are small and dense (the apply policy is 89 lines, the validator 277, the prompt 237). The one place I ranged was `grooming-apply.ts`: I already understood the decision from the policy file, so I only read the apply loop and `applyOp`/`proposeOp` (offset 90) to confirm how a validated op is turned into an apply/propose/skip and which store primitives fire.

## Call chains / symbol following
I traced the full pipeline for BOTH lanes:
- Grooming: `GroomingOperationSchema` (schemas) -> `validateOperations`/`validateOne` (guards, `MUTATES_SOURCE`, `touchesProtected`, `resultingContent`, `duplicatesActive`, `matchesTombstone`) -> `decideApplication` -> `applyOp`/`proposeOp`.
- Intake: `IntakeJudgmentSchema` (six actions) -> `INTAKE_OPERATION_OF` mapping -> `decideApplication` -> the apply/propose switch in `applyIntakeJudgment` (including `proposeSubmission`, `flagMemory`, `splitMemory`, `augmentBody`/`preservesOriginal`).
- Convergence: followed `buildBaseCuratorPrompt`/`CORE`/`INTAKE_MODE`/`GROOMING_MODE` in `curator-prompt.ts` and the shared threshold key in `curator-apply-policy.ts`.
Depth: 3–4 hops per lane (schema -> validate/map -> decide -> execute).

## Verification / cross-checking
- I confirmed the six-operation vocabulary three independent ways and reconciled them: `CuratorOperationType` (create/update/merge/split/archive/noop), the grooming discriminated union (same six `type`s), and the intake discriminated union (six ACTIONS: create/augment/supersede/archive/noop/split). These do NOT match one-to-one, which I initially had to reconcile — see Iteration.
- I verified each guard claim against `validateOne` directly rather than trusting the module header comment: e.g. that archive's empty/duplicate/resurrection checks are vacuous because `newMemoriesOf(archive)=[]` and `resultingContent` hits the `default: return []` branch; that `duplicatesActive` excludes the op's own sources; that `touchesProtected(create)` and `(noop)` return false.
- I verified the "always propose" claim for archive/split by reading both the `decideApplication` body (`archive || split -> propose`) AND the fail-loud `throw new Error("... never auto-applied")` in grooming `applyOp` and the defensive `skip` in intake's apply switch — the code enforces the invariant twice, which corroborates the reading.
- I confirmed there are exactly TWO call sites of `decideApplication` (the grep output showed intake/apply.ts:163 and grooming-apply.ts:109 plus the intake-eval mirror), which supports the "produced HERE and nowhere else" claim in the answer.

## Iteration / hypothesis revision
Initial hypothesis (after the prompt file): "six operations, both lanes emit the same six." Revised after reading `intake/judge.ts`: intake's wire vocabulary is NOT the unified six — it has `augment` and `supersede` (no `merge`), and `INTAKE_OPERATION_OF` collapses augment+supersede -> update and omits merge entirely. I reworked the answer to present the unified `CuratorOperationType` as the canonical enumeration and list, per operation, BOTH the grooming schema and the intake schema(s) that admit it — noting merge is grooming-only and update has two intake wire forms.
Second revision: the question says "hard guards it must clear in validateOperations," but I found `validateOperations` is grooming-only; intake enforces its analogous guards inline in `applyIntakeJudgment` (target existence, `preservesOriginal` no-clobber, split-target-must-be-candidate, archive-flag idempotency). Rather than silently answer only grooming, I made the guard column explicitly the grooming gate and flagged the intake inline equivalents, so the answer is honest about where each guard lives.

## Uncertainty and how I resolved it
- Whether intake `split`/`archive` truly always propose (since intake has no `validateOperations`): resolved by reading `applyIntakeJudgment` — `decideApplication` still gates them (archive/split -> propose), and the code paths (flag queue for archive, `splitMemory` with no archive actor for split) confirm propose-only.
- The one asymmetry I was careful not to overstate: `forceProposal`. I confirmed via the `ApplyDecisionInput` comment ("intake-only today") and that grooming-apply.ts:109 passes no `forceProposal`, so I called it out as the single genuine divergence rather than hedging.
- I did NOT run tests (the question is comprehension, not a fix), but I noted the test files (`grooming-validate.test.ts`, `curator-apply-policy.test.ts`, `intake-apply.test.ts`) exist and corroborate the D13 matrix — I used their existence as a sanity signal, not as a source.
