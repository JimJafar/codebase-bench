# Process Log — persist-1 (durable storage backends of LibrarianStore)

## Tools used (counts approximate)
- **Bash**: 5 calls.
  - 1 `find`/`ls` to survey repo layout + list all `*.ts`.
  - 1 `grep -l "LibrarianStore"` to locate the definition file.
  - 1 `ls -R` over the store subdirs + 1 `grep` for all byte-write primitives
    (`writeFileSync|writeText|createWriteStream|appendFile|...`) across `store/`.
  - 1 `sed -n '150,190p' ... | grep` to spot-check memory-store enclosing fn names.
  - 1 confirmation `grep` narrowing the durable-write site set (excluding reads/tests).
  - 1 `mkdir -p` for the output dir.
- **Read**: 4 calls, all deliberate.
  - `librarian-store.ts` — WHOLE file (487 lines; it's the assembly point, worth
    reading end to end).
  - `corpus/vault.ts` — RANGED (offset 80, 90 lines) around `writeText`.
  - `index/embedding-cache.ts` — WHOLE file (small, 161 lines).
  - `git/sync-git-ops.ts` — WHOLE file (to characterize the git object-store write path).
  - Plus 3 RANGED reads of the sidecar stores (settings/intake/curation `writeAll`)
    issued in one parallel batch.
- **Write**: 2 (the answer + this log).
- No Glob, no Grep tool (used Bash `grep`/`find` instead), no agents, no web.

## Approach: survey first, then targeted drill-down
I surveyed structure first (find + ls) rather than diving in. The `grep -l
LibrarianStore` immediately pinned the canonical file to
`packages/core/src/store/librarian-store.ts`. Reading that whole file gave the
composition: it spreads `...markdownMemory`, `...markdownCuration`,
`...markdownIntake`, `...jsonSettings`, plus `handoffs`, `vaultFiles`,
embedding cache wiring, and a git `commit()` closure. That told me exactly which
sub-stores to chase.

## Whole-file vs ranged reads
Mixed intentionally. Whole-file for the three "hub" files (librarian-store,
embedding-cache, sync-git-ops) where I needed the full construction/contract.
Ranged for the leaf write functions (vault.writeText, the three sidecar
writeAlls) where I already knew the line from grep and only needed the enclosing
function. I did NOT re-read any file.

## Call-chain tracing
Traced the byte-write chain for each candidate backend:
- Memory/handoff/primer/addendum/inbox/vaultFiles → all call `vault.writeText`
  → single `fs.writeFileSync` (corpus/vault.ts:98). Confirmed the fan-in with a
  grep showing every `vault.writeText` call site.
- `commit()` closure → `git.commitAll` → internal `git()` = `execFileSync("git"…)`
  → git object DB. Followed into sync-git-ops to see `commitAll` stages+commits,
  and that `push`/`runGitWithToken` is the backup shipping path.
- Settings/curation/intake → each store's private `writeAll` → `fs.writeFileSync`.
- Embedding cache → store wires `createEmbeddingCache`; its `put` method →
  `fs.writeFileSync` (embedding-cache.ts:113). `embedChunksWithCache` is the
  seam that calls `put`.

## Verification
- Cross-checked every cited symbol against a grep that enumerates ALL durable
  `fs.writeFileSync` sites in the store tree. The final grep returned exactly:
  vault.ts:98, settings-store:51, curation-store:90, intake-store:93,
  embedding-cache:113, and sync-git-ops:210. This confirms my three mechanisms
  are complete and that I'm not missing a persisted vector/keyword index.
- Reconciled the one "extra" hit: sync-git-ops.ts:210 writes the GIT_ASKPASS
  helper — I read its surrounding function and confirmed it's a transient script
  deleted in a `finally` (`fs.rmSync(askDir…)`), so I explicitly excluded it as
  NOT durable. This was the main disambiguation.
- Confirmed "no SQL": no writes go through any db driver; all bottom out at
  `node:fs` (+ the `git` subprocess). Matches the question's stated premise.

## Iteration / hypothesis revision
Initial hypothesis after reading only librarian-store.ts: "git vault + JSON
sidecars + embedding cache = three." That held, but I revised the *granularity*
of mechanism #1 after reading sync-git-ops: the vault actually has TWO byte-write
layers — the working-tree markdown (`writeText`/`fs.writeFileSync`) and the git
object DB (`commitAll` via `execFileSync`). I chose to keep them as ONE physical
mechanism (the git-versioned vault) to land on exactly three, but documented both
primitives so the answer is robust to either reading of "the write primitive."

## Uncertainty and how resolved
- **Is the embedding cache a "durable backend"?** Its own comments call it
  derived/disposable. I resolved this by noting it IS persisted to disk and
  survives restarts, and the store DOES write to it — so it qualifies as a
  physical persistence mechanism even if semantically disposable. Hedged by
  stating this explicitly rather than hiding it.
- **Which counts as the vault's "real write primitive," writeText or commitAll?**
  Resolved by giving both with clear roles (file bytes vs versioned object bytes)
  rather than forcing a single choice.
- Minor: I loosely named memory-store callers (writeMemory/updateMemory/persist)
  without exhaustively pinning each enclosing symbol, since the load-bearing
  claim is that they all funnel through `vault.writeText` — which I verified by
  grep. I did a quick sed spot-check that confirmed multiple `vault.writeText`
  calls inside memory-store functions.
