#!/usr/bin/env bash
# Naive text cross-check for the ground-truth reference set.
#
# Greps the symbol name as a whole word across the librarian repo, excluding
# node_modules and dist (build output). This is the "what a naive ripgrep user
# would find" baseline that the semantic ts-morph set is reconciled against.
#
# Usage: ripgrep-refs.sh <SymbolName> [repo-root]
# Output: lines "file:line:col" (col = 1-based column of the match), sorted.
set -euo pipefail

SYM="${1:?usage: ripgrep-refs.sh <SymbolName> [repo-root]}"
ROOT="${2:-/tmp/e0/librarian}"

cd "$ROOT"

# --vimgrep gives file:line:col per match (one line per match, not per line).
# -w = whole-word (word boundaries), matching a naive `\bSYM\b` search.
# We restrict to TS/TSX source and exclude build output + deps.
rg --vimgrep -w \
   -g '*.ts' -g '*.tsx' -g '*.mts' -g '*.cts' \
   -g '!**/node_modules/**' \
   -g '!**/dist/**' \
   -g '!**/*.d.ts' \
   -- "$SYM" \
  | awk -F: '{printf "%s:%s:%s\n", $1, $2, $3}' \
  | sort -t: -k1,1 -k2,2n -k3,3n
