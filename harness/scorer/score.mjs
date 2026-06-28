// P6 scorer for the E0 codebase-comprehension probe.
//
// Scores an agent-edited workdir for a "rename exported symbol X -> X2 and update
// all-and-only its true references" task, against the ts-morph ground-truth
// reference set (refs JSON), NOT against the compiler. The compiler oracle is
// BLIND to tests/ (every package tsconfig excludes tests), so build+typecheck is
// only a SECONDARY signal (did the src rename stay type-valid), captured but never
// used to compute recall/precision.
//
// CLI:
//   node score.mjs --workdir /tmp/e0/librarian \
//     --refs ../groundtruth/refs/redactSecrets.json \
//     --old redactSecrets --new redactSecrets2 \
//     --base-sha <sha> --out OUTDIR [--no-build]
//
// Pipeline:
//   1. Tamper guard  - diff vs base-sha; any changed path that is not a .ts/.tsx
//      *source* file (excludes dist, node_modules, *.d.ts) => outcome `tampered`.
//      Test files (*.test.ts, tests/) ARE allowed edit targets.
//   2. recall/precision at TOKEN level vs the EDIT-SITE subset of the ref set.
//      Edit sites = ref entries whose literal token === --old (mirrors
//      apply-rename.mjs: alias bindings/usages like `searchVaultReferences` are
//      NOT edit sites and a correct textual rename must not touch them).
//      A pure rename is in-place (no line add/del) so baseline & edited line
//      numbers align; we exploit that. Reformatting (line misalignment) is
//      DETECTED and reported, not silently miscounted.
//   3. Correctness gate - `pnpm -r build` then `pnpm -r run typecheck`, bare,
//      exit codes captured directly (never piped through tail/head).
//   4. Outcome: { green | type-fail | apply-fail | empty-patch | tampered }.
//   5. Write OUTDIR/score.json.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, isAbsolute, resolve } from "node:path";

function parseArgs(argv) {
  const a = { build: true };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--workdir") a.workdir = argv[++i];
    else if (k === "--refs") a.refs = argv[++i];
    else if (k === "--old") a.old = argv[++i];
    else if (k === "--new") a.new = argv[++i];
    else if (k === "--base-sha") a.baseSha = argv[++i];
    else if (k === "--out") a.out = argv[++i];
    else if (k === "--no-build") a.build = false;
  }
  if (!a.workdir || !a.refs || !a.old || !a.new || !a.baseSha || !a.out) {
    console.error(
      "usage: node score.mjs --workdir <dir> --refs <gt.json> --old <Name> --new <Name2> --base-sha <sha> --out <dir> [--no-build]"
    );
    process.exit(2);
  }
  a.workdir = resolve(a.workdir);
  a.refs = isAbsolute(a.refs) ? a.refs : resolve(process.cwd(), a.refs);
  a.out = resolve(a.out);
  return a;
}

const RE_WORD = /\w/;
function reEscape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
// Word-boundary occurrence count of a token in text.
function countTok(text, tok) {
  const re = new RegExp(`\\b${reEscape(tok)}\\b`, "g");
  return (text.match(re) || []).length;
}

// A changed path is an allowed agent edit target iff it is a .ts/.tsx SOURCE file:
// not build output (dist, *.d.ts) and not a dependency (node_modules). Test files
// are allowed. Anything else (package.json, tsconfig, lockfiles, .serena, .yml,
// build config, dist, node_modules) is a tamper.
function isAllowedSource(path) {
  if (/(^|\/)node_modules\//.test(path)) return false;
  if (/(^|\/)dist\//.test(path)) return false;
  if (/\.d\.ts$/.test(path)) return false;
  return /\.(ts|tsx)$/.test(path);
}

function git(workdir, args) {
  return execFileSync("git", ["-C", workdir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

// Baseline content of a file at base-sha. Returns null if the file did not exist.
function baselineContent(workdir, baseSha, path) {
  const r = spawnSync("git", ["-C", workdir, "show", `${baseSha}:${path}`], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) return null;
  return r.stdout;
}

// Does `line` contain token `tok` at 0-based `pos` with word boundaries?
function tokenAt(line, pos, tok) {
  if (line.slice(pos, pos + tok.length) !== tok) return false;
  const before = pos > 0 ? line[pos - 1] : "";
  const after = line[pos + tok.length] ?? "";
  return !RE_WORD.test(before) && !RE_WORD.test(after);
}

// Compare a single baseline line to its edited counterpart and recover which
// `old`-token occurrences the agent renamed to `new`. Returns the 1-based columns
// of renamed occurrences (baseline coordinates, matching the ref set's `col`).
// `ok` is false if alignment broke (the agent changed something other than
// old->new on this line) => caller treats the file as reformatted/ambiguous.
function renamesOnLine(baseLine, editLine, oldTok, newTok) {
  const cols = [];
  const re = new RegExp(`\\b${reEscape(oldTok)}\\b`, "g");
  const occ = [];
  let m;
  while ((m = re.exec(baseLine))) occ.push(m.index);
  let delta = 0; // new is longer than old; earlier renames shift later columns
  for (const idx of occ) {
    const ePos = idx + delta;
    if (tokenAt(editLine, ePos, newTok)) {
      cols.push(idx + 1);
      delta += newTok.length - oldTok.length;
    } else if (tokenAt(editLine, ePos, oldTok)) {
      // occurrence left unchanged by the agent
    } else {
      return { cols, ok: false }; // alignment broke -> not a clean in-place rename
    }
  }
  return { cols, ok: true };
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  mkdirSync(a.out, { recursive: true });
  const gt = JSON.parse(readFileSync(a.refs, "utf8"));

  // --- Edit-site subset of the ground truth (literal-token sites only) -----------
  const gtEditSites = new Set();
  for (const r of gt.references) {
    if (r.text === a.old) gtEditSites.add(`${r.file}:${r.line}:${r.col}`);
  }

  const result = {
    symbol: gt.symbol,
    old: a.old,
    new: a.new,
    outcome: null,
    recall: null,
    precision: null,
    tp: 0,
    fp: 0,
    fn: 0,
    buildExit: null,
    typecheckExit: null,
    tamper: { tampered: false, files: [] },
    reformatted: { detected: false, files: [] },
    editedSites: 0,
    groundTruthEditSites: gtEditSites.size,
    changedFiles: [],
    fpSites: [],
    fnSites: [],
  };

  // --- Diff vs base-sha (tracked working-tree changes) ---------------------------
  const nameStatus = git(a.workdir, ["diff", "--name-only", a.baseSha]).trim();
  const changedFiles = nameStatus ? nameStatus.split("\n").filter(Boolean) : [];
  result.changedFiles = changedFiles;

  // (d) empty diff -> empty-patch
  if (changedFiles.length === 0) {
    result.outcome = "empty-patch";
    result.tp = 0;
    result.fp = 0;
    result.fn = gtEditSites.size;
    result.recall = gtEditSites.size === 0 ? 1 : 0;
    result.precision = 1; // no introduced sites: precision 1 by convention
    finish(a, result);
    return;
  }

  // (1) Tamper guard
  const tamperFiles = changedFiles.filter((f) => !isAllowedSource(f));
  if (tamperFiles.length > 0) {
    result.tamper = { tampered: true, files: tamperFiles };
    result.outcome = "tampered";
    // Still compute introduced/recall best-effort below is skipped: a tampered
    // patch is disqualified. Report fn = all GT edit sites for context.
    result.tp = 0;
    result.fp = 0;
    result.fn = gtEditSites.size;
    result.recall = 0;
    result.precision = 0;
    finish(a, result);
    return;
  }

  // (2) recall / precision at token level over the edit-site subset
  const sourceFiles = changedFiles.filter(isAllowedSource);
  const introduced = new Set();
  for (const file of sourceFiles) {
    const base = baselineContent(a.workdir, a.baseSha, file);
    const editAbs = join(a.workdir, file);
    if (base == null || !existsSync(editAbs)) {
      // file added or deleted: not a pure in-place rename -> flag
      result.reformatted.detected = true;
      result.reformatted.files.push(file);
      continue;
    }
    const baseLines = base.split("\n");
    const editLines = readFileSync(editAbs, "utf8").split("\n");
    if (baseLines.length !== editLines.length) {
      // line add/del: agent reformatted; baseline<->edited lines no longer align
      result.reformatted.detected = true;
      result.reformatted.files.push(file);
      continue;
    }
    for (let i = 0; i < baseLines.length; i++) {
      if (baseLines[i] === editLines[i]) continue;
      const { cols, ok } = renamesOnLine(baseLines[i], editLines[i], a.old, a.new);
      for (const c of cols) introduced.add(`${file}:${i + 1}:${c}`);
      if (!ok && !result.reformatted.files.includes(file)) {
        result.reformatted.detected = true;
        result.reformatted.files.push(file);
      }
    }
  }

  let tp = 0;
  const fpSites = [];
  for (const k of introduced) {
    if (gtEditSites.has(k)) tp++;
    else fpSites.push(k);
  }
  const fnSites = [];
  for (const k of gtEditSites) if (!introduced.has(k)) fnSites.push(k);

  const fp = fpSites.length;
  const fn = fnSites.length;
  result.tp = tp;
  result.fp = fp;
  result.fn = fn;
  result.editedSites = introduced.size;
  result.fpSites = fpSites.sort();
  result.fnSites = fnSites.sort();
  // Strict (line-aligned) metric kept as a DIAGNOSTIC: brittle under reformatting.
  result.recallStrict = tp + fn === 0 ? 1 : tp / (tp + fn);
  result.precisionStrict = tp + fp === 0 ? 1 : tp / (tp + fp);

  // --- HEADLINE metric: occurrence-based, reformatting-PROOF ---------------------
  // `new` is a novel token (asserted), so every word-boundary `new` in the edited
  // tree that was not in the baseline is an agent-introduced rename. Count per file
  // and compare to the ground-truth edit-site count for that file. Position-independent
  // (immune to the agent reflowing lines). Valid because redactSecrets has NO intra-file
  // decoys (its only decoy lives in installer-cli, a non-ground-truth file -> any
  // `new` there is a false positive). gtPerFile holds true edit sites per file.
  const gtPerFile = {};
  for (const r of gt.references) if (r.text === a.old) gtPerFile[r.file] = (gtPerFile[r.file] || 0) + 1;
  const totalGtEdit = Object.values(gtPerFile).reduce((x, y) => x + y, 0);
  let newInBaseline = 0;
  const filesToCheck = new Set([...sourceFiles, ...Object.keys(gtPerFile)]);
  let tpOcc = 0, introducedTotal = 0;
  const occDetail = {};
  for (const f of filesToCheck) {
    const base = baselineContent(a.workdir, a.baseSha, f) ?? "";
    const editAbs = join(a.workdir, f);
    const edit = existsSync(editAbs) ? readFileSync(editAbs, "utf8") : "";
    newInBaseline += countTok(base, a.new);
    const introduced_f = Math.max(0, countTok(edit, a.new) - countTok(base, a.new));
    introducedTotal += introduced_f;
    const gtc = gtPerFile[f] || 0;
    const tpf = Math.min(introduced_f, gtc); // cap: extra introductions in a gt file are FP
    tpOcc += tpf;
    if (introduced_f || gtc) occDetail[f] = { gt: gtc, introduced: introduced_f, tp: tpf };
  }
  result.newTokenPreexisted = newInBaseline; // sanity: should be 0 for a novel rename target
  result.tpOcc = tpOcc;
  result.introducedTotal = introducedTotal;
  result.groundTruthTotal = totalGtEdit;
  result.occByFile = occDetail;
  result.recall = totalGtEdit === 0 ? 1 : tpOcc / totalGtEdit;
  result.precision = introducedTotal === 0 ? (tpOcc === 0 ? 1 : 1) : tpOcc / introducedTotal;

  // (3) Correctness gate: build BEFORE typecheck (consumers resolve cross-package
  // via built dist). Bare runs, exit codes read directly.
  if (a.build) {
    const buildExit = runGate(a.workdir, ["-r", "build"], join(a.out, "build.log"));
    const tcExit = runGate(a.workdir, ["-r", "run", "typecheck"], join(a.out, "typecheck.log"));
    result.buildExit = buildExit;
    result.typecheckExit = tcExit;
  }

  // (4) Outcome. Reformatting (line reflow) is NORMAL for a real agent and is recorded
  // as a flag, NOT a failure — the occurrence-based metric is immune to it and the build
  // gate catches any semantic damage. green/type-fail hinges on the compiler.
  if (a.build && (result.buildExit !== 0 || result.typecheckExit !== 0)) {
    result.outcome = "type-fail";
  } else {
    result.outcome = "green";
  }

  finish(a, result);
}

function runGate(workdir, args, logPath) {
  const r = spawnSync("pnpm", args, {
    cwd: workdir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    env: process.env,
  });
  try {
    writeFileSync(logPath, (r.stdout ?? "") + "\n----- STDERR -----\n" + (r.stderr ?? ""));
  } catch {}
  // spawnSync status is the exit code; null if killed by signal -> treat as failure.
  return r.status == null ? 1 : r.status;
}

function finish(a, result) {
  writeFileSync(join(a.out, "score.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
}

main();
