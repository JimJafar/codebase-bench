#!/usr/bin/env bash
# Reproducibly (re)build the multi-step bug-fix substrate for the "resurrection guard"
# task (bugfix/task-resurrection.txt). The original hand-seeded /tmp/e0/lib-bug1 was lost
# to a /tmp wipe with no committed recipe; this script IS the recipe.
#
# The bug is the "patch-drop bug" the hidden test names: validateOne's step-5
# empty/duplicate/resurrection guards must run over an update's PATCHED result, but the
# bugged resultingContent() drops the patch and returns the PRE-patch content, so such
# updates are wrongly ACCEPTED. Fix = restore the patch merge in resultingContent()'s
# update case. Editing the matchesTombstone matcher (the decoy) fails the hidden positive
# case. This is a faithful RECONSTRUCTION (the exact original mutation is unrecoverable),
# validated below by asserting the two visible target tests go RED.
#
#   bash bugfix/seed-bug-substrate.sh            # -> /var/tmp/e0/lib-bug1 (survives reboots)
#   LIB=/tmp/e0/lib-bug1 bash bugfix/seed-bug-substrate.sh
set -euo pipefail
SRC="${SRC:-/home/jim/code/the-librarian}"
BRANCH="${BRANCH:-feat/ts-project-references}"
LIB="${LIB:-/var/tmp/e0/lib-bug1}"          # /var/tmp = @tmp subvol on the WD drive; survives reboot
TARGET_SRC="packages/core/src/grooming-validate.ts"

echo "[seed] SRC=$SRC branch=$BRANCH -> LIB=$LIB"
rm -rf "$LIB"; mkdir -p "$(dirname "$LIB")"
# Copy the WHOLE working tree (incl. every package's node_modules + prebuilt dist, which are
# gitignored so a clone would miss them). btrfs reflink (=CoW) makes this near-instant and
# space-free when SRC and LIB share the pool (@home and @tmp on the WD drive); it falls back
# to a full copy otherwise. Preserves the pnpm workspace symlinks (relative -> resolve in LIB).
cp -a --reflink=auto "$SRC" "$LIB"
git -C "$LIB" checkout -q "$BRANCH"
git -C "$LIB" checkout -q .            # drop any uncommitted tracked edits; keep gitignored nm/dist
echo "[seed] substrate HEAD: $(git -C "$LIB" rev-parse --short HEAD)"

# Introduce the patch-drop bug: resultingContent()'s update case must merge the patch over
# the existing memory; the bug returns the pre-patch content instead.
python3 - "$LIB/$TARGET_SRC" <<'PY'
import sys
p = sys.argv[1]
s = open(p).read()
clean = "return [{ title: op.patch.title ?? existing.title, body: op.patch.body ?? existing.body }];"
bug   = "return [{ title: existing.title, body: existing.body }]; // BUG(patch-drop): guards see pre-patch content"
assert clean in s, "clean update-case line not found — source drifted; update the seed script"
open(p, "w").write(s.replace(clean, bug))
print("[seed] patch-drop bug applied to resultingContent() update case")
PY

# Commit the bug so it is the substrate's BASE state: run-bugfix.sh's reset_lib does
# `git checkout .` between runs (would otherwise revert the bug), and the grader diffs the
# agent's fix against HEAD. dist/ is gitignored, so this commits only the source change.
git -C "$LIB" commit -q -am "seed(bugfix): introduce patch-drop resurrection-guard bug"
echo "[seed] bug committed; BASE=$(git -C "$LIB" rev-parse --short HEAD)"

echo "[seed] building @librarian/core with the bug ..."
cd "$LIB"
pnpm --filter @librarian/core build >/dev/null 2>&1 || { echo "[seed] BUILD FAILED"; exit 1; }

# Validate: the two visible target tests must FAIL now (red = bug is live).
echo "[seed] verifying the two target tests are RED ..."
set +e
out="$(pnpm --filter @librarian/core exec vitest run tests/grooming-validate.test.ts 2>&1)"
code=$?
set -e
echo "$out" | grep -E "Tests .*failed|resurrect|patched result" | tail -5 || true
if [ $code -eq 0 ]; then
  echo "[seed] ERROR: target tests PASSED — bug did not take. Substrate invalid."; exit 1
fi
echo "[seed] OK — substrate ready at $LIB (target tests red as expected). base_sha=$(git -C "$LIB" rev-parse HEAD)"
