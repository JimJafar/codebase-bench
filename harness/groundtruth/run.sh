#!/usr/bin/env bash
# Regenerate the ground-truth reference sets + ripgrep cross-check + reconciliation
# reports for the E0 probe symbols. Deterministic and re-runnable.
#
# Symbols:
#   redactSecrets    (packages/core/src/grooming-redaction.ts)  -- decoy collision, cross-package
#   searchReferences (packages/core/src/store/corpus-index.ts)  -- aliased import + 3 decoy classes
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p refs

gen() { # name  deffile
  local name="$1" file="$2"
  node enumerate-refs.mjs --file "$file" --name "$name" --out "refs/$name.json" --quiet
  ./ripgrep-refs.sh "$name" > "refs/$name.ripgrep.txt"
  node reconcile.mjs "refs/$name.json" "refs/$name.ripgrep.txt" > "refs/$name.reconcile.txt"
  echo "== $name =="; head -3 "refs/$name.reconcile.txt"
}

gen redactSecrets    packages/core/src/grooming-redaction.ts
gen searchReferences packages/core/src/store/corpus-index.ts
echo "artifacts in refs/"
