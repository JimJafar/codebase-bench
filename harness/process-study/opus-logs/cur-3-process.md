# Process log — cur-3

## Tools used (counts approximate)
- **Bash (grep/find): 4 calls.**
  1. `grep -rln validateOne ... --include=*.ts` — located the single defining file (initial attempt failed because zsh globbed `--include=*.ts` when unquoted; re-ran with quotes).
  2. `find ... *.ts | grep -v node_modules` — a quick repo-structure survey (ran in parallel with the first grep).
  3. `grep -rn` to confirm `matchesTombstone` / `curationContentFingerprint` exist in `grooming-fingerprint.ts` and `redactSecrets` in `grooming-redaction.ts` (verification).
- **Read: 1 call, whole-file.** Read all 277 lines of `packages/core/src/grooming-validate.ts`.
- **Glob: 0** (used `find` via Bash instead).
- No re-reads were needed.

## Approach
- I did a light structure survey (one `find`) in parallel with the targeted `validateOne` grep, but this question is narrow, so I effectively dove straight to the defining file. `validateOne` is defined in exactly one place, so locating it was trivial.
- Read the whole file rather than a range because `validateOne` delegates to ~10 sibling helpers in the same file (`referencedMemoryIds`, `newMemoriesOf`, `resultingContent`, `patchTouchesBoundary`, `memoryHasSecret`, `patchHasSecret`, `textHasSecret`, `duplicatesActive`, `touchesProtected`, `reject`, plus the `MUTATES_SOURCE` set). Reading everything was cheaper and less error-prone than ranged reads.

## Tracing call chains
- `validateOne` (lines 111–155) is the spine. Each guard is a numbered block with an inline comment, and each returns via `reject(...)` with a literal string — so the "fixed reject reason" mapping is read directly.
- Followed the delegation chain for the secret guard two levels deep: `memoryHasSecret`/`patchHasSecret` → `textHasSecret` → `redactSecrets` (imported). For duplicate/resurrection I followed to `curationContentFingerprint` and `matchesTombstone`.
- The critical distinction — raw input vs resulting content — was traced through `resultingContent` (lines 196–212): guards 5/6/7 all take its output, and for `update` it merges patch over existing (`op.patch.title ?? existing.title`). Guards 1–4 read `referencedMemoryIds`, `op.patch`, and `newMemoriesOf` (raw). Confirmed this matches the header comment at lines 10–12.

## Verification
- Cross-checked the three cross-file helpers with a grep: `curationContentFingerprint` (grooming-fingerprint.ts:61), `matchesTombstone` (grooming-fingerprint.ts:93), `redactSecrets` (grooming-redaction.ts:142) — all exist where the imports claim.
- Cross-checked my derived "which run over resulting content" answer against the file's own header comment (lines 10–12), which independently states empty/duplicate/resurrection apply to the RESULTING content including an update's patched memory. Code and comment agree — no contradiction to reconcile.

## Iteration / uncertainty
- Initial hypothesis after reading the header comment (lines 3–15) already predicted the answer; reading the body confirmed rather than revised it, so little iteration was needed.
- One point I made sure not to overstate: the secret guard. The comment groups "secret" among the hard guards, but I verified it operates on `newMemoriesOf(op)` and the raw `op.patch`, NOT `resultingContent` — so it is a raw-input guard, distinct from empty/duplicate/resurrection. This was the only place a naive reading could have mislabeled a guard.
- Also distinguished `touchesProtected` as an accept-path tagging helper, not a guard, so I excluded it from the guard list while noting it.
- No unresolved uncertainty; answer is grounded in a single self-contained file plus three confirmed helper locations.
