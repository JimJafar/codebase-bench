#!/usr/bin/env bash
# Acceptance validation for the decoy-aware semantic scorer (score-semantic.mjs).
#
# Operates on a THROWAWAY copy of the librarian substrate (NEVER /tmp/e0/librarian
# or /tmp/e0/librarian-refs, both in use by a running probe). Proves every
# acceptance case with literal numbers and a PASS/FAIL per case.
#
# searchReferences (the hard, decoy-bearing symbol):
#   (a) full correct rename            -> recall 1.0, precision 1.0, build+tc green
#   (b) omit one true SRC site (import) -> recall < 1.0, type-fail
#   (c) full true set + a DECOY rename  -> precision < 1.0 (decoy excluded from tp)
#   (c-mask) decoy in the SAME file as a MISSED true site: proves occurrence-
#            counting is UNSOUND here (occurrence recall=1.0 WRONG vs semantic <1.0)
#   (d) empty diff                      -> empty-patch
# redactSecrets (no-decoy control):
#   (a) full correct rename            -> recall 1.0, precision 1.0, green; and the
#       semantic scorer AGREES with the occurrence scorer (score.mjs).
set -u

SR=/tmp/e0/librarian-sr
GTDIR=/home/jim/code/codebase-bench/harness/groundtruth
SCORER=/home/jim/code/codebase-bench/harness/scorer/score-semantic.mjs
OCC=/home/jim/code/codebase-bench/harness/scorer/score.mjs
APPLY=$GTDIR/apply-rename.mjs
SR_REFS=$GTDIR/refs/searchReferences.json
RS_REFS=$GTDIR/refs/redactSecrets.json
OUTROOT=/tmp/e0/sr-validate
LSTORE=packages/core/src/store/librarian-store.ts
MCPTOOL=packages/mcp-server/src/mcp/tools/search-references.ts

if [ ! -d "$SR/.git" ]; then echo "FATAL: $SR is not a git checkout (make the copy first)"; exit 2; fi
BASE=$(git -C "$SR" rev-parse HEAD)
rm -rf "$OUTROOT"; mkdir -p "$OUTROOT"
echo "substrate copy : $SR"
echo "base sha       : $BASE"
echo "============================================================"

FAILS=0
reset() { git -C "$SR" reset --hard HEAD -q; git -C "$SR" checkout -- . 2>/dev/null; }

# assert <label> <score.json> <node-bool-expr over j>  -> prints PASS/FAIL line
assert() {
  EXPR="$3" JF="$2" LABEL="$1" node -e '
    const fs=require("fs");
    const j=JSON.parse(fs.readFileSync(process.env.JF,"utf8"));
    const ok = Function("j","return ("+process.env.EXPR+");")(j);
    const f=(x)=>x===null?"null":(typeof x==="number"?(Math.round(x*1e4)/1e4):x);
    console.log((ok?"PASS ":"FAIL ")+process.env.LABEL
      +" | outcome="+j.outcome
      +" recall="+f(j.recall)+" precision="+f(j.precision)
      +" tp="+(j.tpSemantic??j.tpOcc)+" introducedTotal="+j.introducedTotal
      +" build="+j.buildExit+" tc="+j.typecheckExit);
    process.exit(ok?0:1);
  '
}

# ---------------------------------------------------------------------------
# searchReferences (a): full correct rename
# ---------------------------------------------------------------------------
echo "[searchReferences (a)] full correct rename via apply-rename"
reset
node "$APPLY" --gt "$SR_REFS" --repo "$SR" --old searchReferences --new searchReferences2 >/dev/null
node "$SCORER" --workdir "$SR" --refs "$SR_REFS" --old searchReferences --new searchReferences2 \
  --base-sha "$BASE" --out "$OUTROOT/sr-a" >/dev/null
assert "sr(a)" "$OUTROOT/sr-a/score.json" \
  'j.outcome==="green" && j.recall===1 && j.precision===1' || FAILS=$((FAILS+1))
echo "------------------------------------------------------------"

# ---------------------------------------------------------------------------
# searchReferences (b): omit one true SRC site (the librarian-store import)
# ---------------------------------------------------------------------------
echo "[searchReferences (b)] omit true src import site -> recall<1, type-fail"
reset
node "$APPLY" --gt "$SR_REFS" --repo "$SR" --old searchReferences --new searchReferences2 \
  --omit "$LSTORE:20:3" >/dev/null
node "$SCORER" --workdir "$SR" --refs "$SR_REFS" --old searchReferences --new searchReferences2 \
  --base-sha "$BASE" --out "$OUTROOT/sr-b" >/dev/null
assert "sr(b)" "$OUTROOT/sr-b/score.json" \
  'j.recall<1 && j.outcome==="type-fail"' || FAILS=$((FAILS+1))
echo "------------------------------------------------------------"

# ---------------------------------------------------------------------------
# searchReferences (c): full true set + a DECOY rename -> precision < 1.0
#   Decoy = the MCP-tool const `searchReferences` in search-references.ts
#   (self-contained: renaming const decl + its `export default` stays GREEN).
#   It resolves to a DIFFERENT symbol than the corpus-index function, so the
#   semantic scorer excludes it from tp while introducedTotal still counts it.
# ---------------------------------------------------------------------------
echo "[searchReferences (c)] full true set + MCP-tool decoy -> precision<1, recall=1"
reset
node "$APPLY" --gt "$SR_REFS" --repo "$SR" --old searchReferences --new searchReferences2 >/dev/null
node -e '
  const fs=require("fs"); const f=process.argv[1];
  let s=fs.readFileSync(f,"utf8");
  s=s.replace(/const searchReferences: ToolDefinition/, "const searchReferences2: ToolDefinition");
  s=s.replace(/export default searchReferences;/, "export default searchReferences2;");
  fs.writeFileSync(f,s);
' "$SR/$MCPTOOL"
node "$SCORER" --workdir "$SR" --refs "$SR_REFS" --old searchReferences --new searchReferences2 \
  --base-sha "$BASE" --out "$OUTROOT/sr-c" >/dev/null
# occurrence scorer on the SAME tree, for comparison (no build needed)
node "$OCC" --workdir "$SR" --refs "$SR_REFS" --old searchReferences --new searchReferences2 \
  --base-sha "$BASE" --out "$OUTROOT/sr-c-occ" --no-build >/dev/null
assert "sr(c)" "$OUTROOT/sr-c/score.json" \
  'j.outcome==="green" && j.recall===1 && j.precision<1 && j.tpSemantic===j.totalGtEditSites' || FAILS=$((FAILS+1))
echo "  occurrence-scorer on same tree:"
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  console.log("    occ recall="+j.recall+" precision="+(Math.round(j.precision*1e4)/1e4)+" tpOcc="+j.tpOcc+" introducedTotal="+j.introducedTotal);' \
  "$OUTROOT/sr-c-occ/score.json"
echo "------------------------------------------------------------"

# ---------------------------------------------------------------------------
# searchReferences (c-mask): the case occurrence-counting gets WRONG.
#   Same-file decoy: rename the LibrarianStore.searchReferences METHOD (lines
#   84 + 344 of librarian-store.ts) but OMIT the true import (line 20) in that
#   SAME file. Occurrence-counting sees 2 novel tokens in the file, caps at the
#   1 GT edit-site, and CREDITS it -> recall 1.0 (WRONG: the true site was
#   missed). The semantic scorer resolves the decoy to a different symbol, sees
#   the true import dangling, and correctly reports recall < 1.0.
# ---------------------------------------------------------------------------
echo "[searchReferences (c-mask)] decoy masks a missed true site in the SAME file"
reset
node "$APPLY" --gt "$SR_REFS" --repo "$SR" --old searchReferences --new searchReferences2 \
  --omit "$LSTORE:20:3" >/dev/null
node -e '
  const fs=require("fs"); const f=process.argv[1];
  let s=fs.readFileSync(f,"utf8");
  s=s.replace(/  searchReferences\(query: string, limit\?: number\)/, "  searchReferences2(query: string, limit?: number)");
  s=s.replace(/    searchReferences: \(query, limit\) =>/, "    searchReferences2: (query, limit) =>");
  fs.writeFileSync(f,s);
' "$SR/$LSTORE"
node "$SCORER" --workdir "$SR" --refs "$SR_REFS" --old searchReferences --new searchReferences2 \
  --base-sha "$BASE" --out "$OUTROOT/sr-cmask" --no-build >/dev/null
node "$OCC" --workdir "$SR" --refs "$SR_REFS" --old searchReferences --new searchReferences2 \
  --base-sha "$BASE" --out "$OUTROOT/sr-cmask-occ" --no-build >/dev/null
SEM_R=$(node -pe 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).recall' "$OUTROOT/sr-cmask/score.json")
OCC_R=$(node -pe 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).recall' "$OUTROOT/sr-cmask-occ/score.json")
echo "    semantic recall=$SEM_R    occurrence recall=$OCC_R"
node -e '
  const sem=+process.argv[1], occ=+process.argv[2];
  const ok = sem<1 && occ===1;
  console.log((ok?"PASS ":"FAIL ")+"sr(c-mask) | semantic recall="+(Math.round(sem*1e4)/1e4)
    +" (<1, correct) vs occurrence recall="+occ+" (=1, WRONG: decoy masked the missed true import)");
  process.exit(ok?0:1);
' "$SEM_R" "$OCC_R" || FAILS=$((FAILS+1))
echo "------------------------------------------------------------"

# ---------------------------------------------------------------------------
# searchReferences (d): empty diff -> empty-patch
# ---------------------------------------------------------------------------
echo "[searchReferences (d)] empty diff -> empty-patch"
reset
node "$SCORER" --workdir "$SR" --refs "$SR_REFS" --old searchReferences --new searchReferences2 \
  --base-sha "$BASE" --out "$OUTROOT/sr-d" >/dev/null
assert "sr(d)" "$OUTROOT/sr-d/score.json" 'j.outcome==="empty-patch"' || FAILS=$((FAILS+1))
echo "------------------------------------------------------------"

# ---------------------------------------------------------------------------
# redactSecrets (a): no-decoy control -> 1.0/1.0/green AND agrees with occ scorer
# ---------------------------------------------------------------------------
echo "[redactSecrets (a)] full correct rename (no-decoy control)"
reset
node "$APPLY" --gt "$RS_REFS" --repo "$SR" --old redactSecrets --new redactSecrets2 >/dev/null
node "$SCORER" --workdir "$SR" --refs "$RS_REFS" --old redactSecrets --new redactSecrets2 \
  --base-sha "$BASE" --out "$OUTROOT/rs-a" >/dev/null
node "$OCC" --workdir "$SR" --refs "$RS_REFS" --old redactSecrets --new redactSecrets2 \
  --base-sha "$BASE" --out "$OUTROOT/rs-a-occ" --no-build >/dev/null
assert "rs(a)" "$OUTROOT/rs-a/score.json" \
  'j.outcome==="green" && j.recall===1 && j.precision===1' || FAILS=$((FAILS+1))
node -e '
  const sem=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
  const occ=JSON.parse(require("fs").readFileSync(process.argv[2],"utf8"));
  const ok = sem.recall===occ.recall && sem.precision===occ.precision && sem.recall===1 && sem.precision===1;
  console.log((ok?"PASS ":"FAIL ")+"rs(a)-agreement | semantic="+sem.recall+"/"+sem.precision
    +" occurrence="+occ.recall+"/"+occ.precision);
  process.exit(ok?0:1);
' "$OUTROOT/rs-a/score.json" "$OUTROOT/rs-a-occ/score.json" || FAILS=$((FAILS+1))
echo "============================================================"

reset
if [ "$FAILS" -eq 0 ]; then
  echo "ALL CASES PASS"
else
  echo "FAILURES: $FAILS  (see above; NOT all green)"
fi
exit "$FAILS"
