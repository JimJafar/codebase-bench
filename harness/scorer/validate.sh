#!/usr/bin/env bash
# Acceptance harness for the P6 scorer. Proves the four required cases against a
# throwaway copy of /tmp/e0/librarian for the redactSecrets rename. Also doubles
# as a cross-check of the P5 ground truth: case (a) (the FULL correct ref set)
# MUST score 1.0/1.0/green — if it does not, the ground truth is wrong.
#
#   (a) full correct rename        => recall=1.0 precision=1.0 build=0 tc=0 green
#   (b) omit one src (non-test)     => recall<1.0 AND outcome type-fail
#   (c) full + decoy site           => precision<1.0
#   (d) empty diff                  => outcome empty-patch
#
# Never mutates /tmp/e0/librarian; works on a copy and leaves it untouched.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="/tmp/e0/librarian"
WORK="/tmp/e0/scorer-validate"
GT="$HERE/../groundtruth/refs/redactSecrets.json"
APPLY="$HERE/../groundtruth/apply-rename.mjs"
OLD="redactSecrets"
NEW="redactSecrets2"

echo "== preparing throwaway copy at $WORK =="
rm -rf "$WORK"
cp -a "$SRC" "$WORK"
BASE="$(git -C "$WORK" rev-parse HEAD)"
echo "base-sha: $BASE"

reset() { git -C "$WORK" checkout -q -- . ; }

run_score() { # outdir
  node "$HERE/score.mjs" --workdir "$WORK" --refs "$GT" --old "$OLD" --new "$NEW" \
    --base-sha "$BASE" --out "$1" >/dev/null
}

# field <score.json> <key>  -> prints value
field() { node -e 'const s=require(process.argv[1]);const v=s[process.argv[2]];console.log(typeof v==="object"?JSON.stringify(v):v)' "$1" "$2"; }

FAILS=0
check() { # label condition-result(0/1)
  if [ "$2" = "1" ]; then echo "    PASS: $1"; else echo "    FAIL: $1"; FAILS=$((FAILS+1)); fi
}
flt_lt() { node -e 'process.exit(Number(process.argv[1])<Number(process.argv[2])?0:1)' "$1" "$2" && echo 1 || echo 0; }
flt_eq() { node -e 'process.exit(Number(process.argv[1])===Number(process.argv[2])?0:1)' "$1" "$2" && echo 1 || echo 0; }
str_eq() { [ "$1" = "$2" ] && echo 1 || echo 0; }

# ---------------------------------------------------------------------------- (a)
echo "== (a) FULL correct rename =="
reset
node "$APPLY" --gt "$GT" --repo "$WORK" --old "$OLD" --new "$NEW"
run_score "$WORK/.score-a"
SJ="$WORK/.score-a/score.json"
A_RECALL=$(field "$SJ" recall); A_PREC=$(field "$SJ" precision)
A_OUT=$(field "$SJ" outcome); A_B=$(field "$SJ" buildExit); A_TC=$(field "$SJ" typecheckExit)
A_TP=$(field "$SJ" tp); A_FP=$(field "$SJ" fp); A_FN=$(field "$SJ" fn); A_GT=$(field "$SJ" groundTruthEditSites)
echo "    recall=$A_RECALL precision=$A_PREC outcome=$A_OUT build=$A_B tc=$A_TC tp=$A_TP fp=$A_FP fn=$A_FN gtEdit=$A_GT"
check "recall == 1.0"        "$(flt_eq "$A_RECALL" 1)"
check "precision == 1.0"     "$(flt_eq "$A_PREC" 1)"
check "build exit == 0"      "$(flt_eq "$A_B" 0)"
check "typecheck exit == 0"  "$(flt_eq "$A_TC" 0)"
check "outcome == green"     "$(str_eq "$A_OUT" green)"

# ---------------------------------------------------------------------------- (b)
echo "== (b) omit one src (non-test) site: curator-prompt.ts:163:10 usage =="
reset
node "$APPLY" --gt "$GT" --repo "$WORK" --old "$OLD" --new "$NEW" \
  --omit packages/core/src/curator-prompt.ts:163:10
run_score "$WORK/.score-b"
SJ="$WORK/.score-b/score.json"
B_RECALL=$(field "$SJ" recall); B_OUT=$(field "$SJ" outcome)
B_B=$(field "$SJ" buildExit); B_TC=$(field "$SJ" typecheckExit); B_FN=$(field "$SJ" fn)
echo "    recall=$B_RECALL outcome=$B_OUT build=$B_B tc=$B_TC fn=$B_FN fnSites=$(field "$SJ" fnSites)"
check "recall < 1.0"         "$(flt_lt "$B_RECALL" 1)"
check "outcome == type-fail" "$(str_eq "$B_OUT" type-fail)"

# ---------------------------------------------------------------------------- (c)
echo "== (c) full correct + DECOY (installer-cli redactSecrets, different symbol) =="
reset
node "$APPLY" --gt "$GT" --repo "$WORK" --old "$OLD" --new "$NEW"
node -e 'const fs=require("fs");const f=process.argv[1];let s=fs.readFileSync(f,"utf8");s=s.replace("export function redactSecrets(","export function redactSecrets2(");fs.writeFileSync(f,s)' \
  "$WORK/packages/installer-cli/src/server/redact.ts"
run_score "$WORK/.score-c"
SJ="$WORK/.score-c/score.json"
C_RECALL=$(field "$SJ" recall); C_PREC=$(field "$SJ" precision)
C_OUT=$(field "$SJ" outcome); C_FP=$(field "$SJ" fp)
echo "    recall=$C_RECALL precision=$C_PREC outcome=$C_OUT fp=$C_FP fpSites=$(field "$SJ" fpSites)"
check "precision < 1.0"      "$(flt_lt "$C_PREC" 1)"
check "recall == 1.0 (full set still complete)" "$(flt_eq "$C_RECALL" 1)"

# ---------------------------------------------------------------------------- (d)
echo "== (d) empty diff =="
reset
run_score "$WORK/.score-d"
SJ="$WORK/.score-d/score.json"
D_OUT=$(field "$SJ" outcome)
echo "    outcome=$D_OUT recall=$(field "$SJ" recall) precision=$(field "$SJ" precision)"
check "outcome == empty-patch" "$(str_eq "$D_OUT" empty-patch)"

# leave the copy reset to baseline (clean)
reset
echo ""
echo "================ SUMMARY ================"
echo "(a) recall=$A_RECALL precision=$A_PREC build=$A_B tc=$A_TC outcome=$A_OUT"
echo "(b) recall=$B_RECALL build=$B_B tc=$B_TC outcome=$B_OUT"
echo "(c) recall=$C_RECALL precision=$C_PREC outcome=$C_OUT"
echo "(d) outcome=$D_OUT"
echo "FAILURES: $FAILS"
[ "$FAILS" -eq 0 ] && echo "VALIDATE: ALL PASS" || echo "VALIDATE: FAILED"
exit "$FAILS"
