// Decoy-aware, reformatting-proof SEMANTIC scorer for the E0 rename probe.
//
// WHY THIS EXISTS (vs score.mjs):
//   score.mjs has two recall/precision metrics:
//     - a strict line-aligned one (brittle when the agent reflows lines), and
//     - an occurrence-based one (counts novel `<new>` word-boundary tokens per file).
//   The occurrence metric is ONLY valid when the symbol has NO intra-file decoys.
//   True for `redactSecrets`; FALSE for `searchReferences`, which has same-named
//   DECOYS that resolve to OTHER definitions (a `LibrarianStore.searchReferences`
//   METHOD, an MCP-tool `searchReferences`, a tRPC `vault.searchReferences`
//   procedure) — some in the SAME file as a real reference
//   (packages/core/src/store/librarian-store.ts). Token-counting cannot tell a
//   true reference from a decoy in the same file.
//
// THE APPROACH (semantic re-enumeration on the EDITED tree):
//   After the agent renames <old>->-<new> in the workdir, build a ts-morph Project
//   (via groundtruth/project.mjs's @librarian/*->src overlay, rooted at the EDITED
//   workdir through the E0_REPO_ROOT env override) and enumerate references to the
//   TRUE renamed symbol, identified by its DEFINITION LOCATION (the def that was
//   <old> at the ground truth's `definition` file is now <new> at the same file;
//   we find that def node by name <new> in that file). The references that resolve
//   to that def AND now read literally <new> are the sites the agent renamed that
//   belong to the true symbol. Decoys renamed to <new> resolve to a DIFFERENT
//   definition (or dangle) and are therefore excluded. We compare per-file COUNTS
//   to the ground truth => position-independent (reformatting-proof) and
//   symbol-resolved (decoy-aware).
//
//     tpSemantic = sum over GT files of min(trueRenamedRefsInFile, gtEditSitesInFile)
//     recall     = tpSemantic / totalGtEditSites
//     introducedTotal = total novel <new> word-boundary tokens in the edited tree
//                       vs baseline (RAW count: includes decoy renames + def + true refs)
//     precision  = tpSemantic / introducedTotal
//       (renaming a decoy inflates introducedTotal but not tpSemantic => precision
//        drops; correct.)
//
//   Alias handling: the import `searchReferences as searchVaultReferences` means
//   some references to the true symbol read `searchVaultReferences`, NOT <new>.
//   Those are NOT edit sites (a correct textual rename must not touch them) and are
//   excluded from trueRenamedRefs by the text===<new> filter; they also never count
//   toward introducedTotal because `searchVaultReferences` != <new> as a token.
//
//   Degradation: a def that can't be found => outcome `def-missing`. A tree that
//   ts-morph cannot fully resolve is handled gracefully (ts-morph is parse-
//   tolerant) and noted in `notes`/`resolveDegraded`.
//
// REUSED FROM score.mjs: tamper guard, build-before-typecheck gate, outcome
// classes { green | type-fail | apply-fail | def-missing | empty-patch | tampered },
// CLI shape.
//
// CLI:
//   node score-semantic.mjs --workdir <dir> --refs <gt.json> \
//     --old <Name> --new <Name2> --base-sha <sha> --out <dir> [--no-build]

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
      "usage: node score-semantic.mjs --workdir <dir> --refs <gt.json> --old <Name> --new <Name2> --base-sha <sha> --out <dir> [--no-build]"
    );
    process.exit(2);
  }
  a.workdir = resolve(a.workdir);
  a.refs = isAbsolute(a.refs) ? a.refs : resolve(process.cwd(), a.refs);
  a.out = resolve(a.out);
  return a;
}

function reEscape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
// Word-boundary occurrence count of a token in text (raw: includes comments/strings).
function countTok(text, tok) {
  const re = new RegExp(`\\b${reEscape(tok)}\\b`, "g");
  return (text.match(re) || []).length;
}

// A changed path is an allowed agent edit target iff it is a .ts/.tsx SOURCE file:
// not build output (dist, *.d.ts) and not a dependency (node_modules). Test files
// (*.test.ts, tests/) are allowed. Anything else is a tamper.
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

// Find the authoritative definition name-node for `name` in `file` (mirrors
// enumerate-refs.mjs's findDefNameNode). Prefer a declaration at `line` if given.
function findDefNameNode(Node, sourceFile, name, line) {
  const candidates = [];
  for (const [exportName, decls] of sourceFile.getExportedDeclarations()) {
    if (exportName !== name) continue;
    for (const d of decls) {
      if (d.getSourceFile() !== sourceFile) continue; // only defs physically here
      let node = null;
      if (typeof d.getNameNode === "function") node = d.getNameNode();
      if (!node && typeof d.getNameNodes === "function") node = d.getNameNodes()?.[0];
      if (node) candidates.push(node);
    }
  }
  if (candidates.length === 0) {
    sourceFile.forEachDescendant((d) => {
      if (
        (Node.isFunctionDeclaration(d) ||
          Node.isClassDeclaration(d) ||
          Node.isVariableDeclaration(d) ||
          Node.isInterfaceDeclaration(d) ||
          Node.isTypeAliasDeclaration(d) ||
          Node.isEnumDeclaration(d)) &&
        d.getName?.() === name
      ) {
        const n = d.getNameNode?.();
        if (n) candidates.push(n);
      }
    });
  }
  if (candidates.length === 0) return null;
  if (line != null) {
    const m = candidates.find((c) => c.getStartLineNumber() === line);
    if (m) return m;
  }
  return candidates[0];
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  mkdirSync(a.out, { recursive: true });
  const gt = JSON.parse(readFileSync(a.refs, "utf8"));

  // --- Edit-site subset of the ground truth (literal-token sites only) -----------
  // Edit sites = ref entries whose literal token === <old> (mirrors apply-rename.mjs).
  // For searchReferences this excludes the 2 alias entries (token searchVaultReferences).
  const gtPerFile = {};
  for (const r of gt.references) {
    if (r.text === a.old) gtPerFile[r.file] = (gtPerFile[r.file] || 0) + 1;
  }
  const totalGtEditSites = Object.values(gtPerFile).reduce((x, y) => x + y, 0);

  const result = {
    symbol: gt.symbol,
    old: a.old,
    new: a.new,
    metric: "semantic",
    outcome: null,
    recall: null,
    precision: null,
    tpSemantic: 0,
    introducedTotal: 0,
    totalGtEditSites,
    groundTruthEditSitesByFile: gtPerFile,
    trueRenamedByFile: {},
    introducedByFile: {},
    definition: gt.definition ?? null,
    defResolved: null,
    resolveDegraded: false,
    newTokenPreexisted: 0,
    buildExit: null,
    typecheckExit: null,
    tamper: { tampered: false, files: [] },
    reformatted: { detected: false, files: [] },
    changedFiles: [],
    notes: [],
  };

  // --- Diff vs base-sha ----------------------------------------------------------
  const nameStatus = git(a.workdir, ["diff", "--name-only", a.baseSha]).trim();
  const changedFiles = nameStatus ? nameStatus.split("\n").filter(Boolean) : [];
  result.changedFiles = changedFiles;

  // (d) empty diff -> empty-patch
  if (changedFiles.length === 0) {
    result.outcome = "empty-patch";
    result.tpSemantic = 0;
    result.recall = totalGtEditSites === 0 ? 1 : 0;
    result.precision = 1; // no introduced sites: precision 1 by convention
    finish(a, result);
    return;
  }

  // (1) Tamper guard
  const tamperFiles = changedFiles.filter((f) => !isAllowedSource(f));
  if (tamperFiles.length > 0) {
    result.tamper = { tampered: true, files: tamperFiles };
    result.outcome = "tampered";
    result.recall = 0;
    result.precision = 0;
    finish(a, result);
    return;
  }

  const sourceFiles = changedFiles.filter(isAllowedSource);

  // --- introducedTotal: novel <new> word-boundary tokens (RAW) vs baseline -------
  // Only changed files can introduce novel tokens; we also scan GT files defensively.
  // newTokenPreexisted is a sanity check: <new> must be a NOVEL token (expect 0).
  const introducedByFile = {};
  let introducedTotal = 0;
  let newTokenPreexisted = 0;
  const filesToScan = new Set([...sourceFiles, ...Object.keys(gtPerFile)]);
  for (const f of filesToScan) {
    const base = baselineContent(a.workdir, a.baseSha, f) ?? "";
    const editAbs = join(a.workdir, f);
    const edit = existsSync(editAbs) ? readFileSync(editAbs, "utf8") : "";
    const baseCount = countTok(base, a.new);
    newTokenPreexisted += baseCount;
    const introduced_f = Math.max(0, countTok(edit, a.new) - baseCount);
    if (introduced_f > 0) introducedByFile[f] = introduced_f;
    introducedTotal += introduced_f;

    // Reformatting note (NOT a failure): line-count change means the agent reflowed.
    const baseLines = base.split("\n").length;
    const editLines = edit.split("\n").length;
    if (base && edit && baseLines !== editLines && !result.reformatted.files.includes(f)) {
      result.reformatted.detected = true;
      result.reformatted.files.push(f);
    }
  }
  result.introducedTotal = introducedTotal;
  result.introducedByFile = introducedByFile;
  result.newTokenPreexisted = newTokenPreexisted;
  if (newTokenPreexisted > 0) {
    result.notes.push(
      `WARN: <new>='${a.new}' pre-existed ${newTokenPreexisted}x in baseline; not a novel token — introducedTotal/precision may be skewed.`
    );
  }

  // --- Semantic enumeration over the EDITED tree ---------------------------------
  // Build a ts-morph Project rooted at the edited workdir (E0_REPO_ROOT override),
  // find the TRUE def (now named <new> in the GT definition file), enumerate its
  // references, and count per file those that read literally <new>.
  process.env.E0_REPO_ROOT = a.workdir;
  let buildProject, rel, Node;
  try {
    ({ buildProject, rel, Node } = await import(new URL("../groundtruth/project.mjs", import.meta.url)));
  } catch (e) {
    result.notes.push(`ERROR: could not load ts-morph tooling: ${e.message}`);
    result.resolveDegraded = true;
  }

  let defResolved = false;
  const trueRenamedByFile = {};
  if (buildProject && Node) {
    // Parse GT definition "file:line".
    let defFileRel = null;
    let defLine = null;
    if (gt.definition) {
      const idx = gt.definition.lastIndexOf(":");
      defFileRel = gt.definition.slice(0, idx);
      defLine = Number(gt.definition.slice(idx + 1)) || null;
    }
    try {
      const { project } = buildProject();
      result.notes.push(`project files: ${project.getSourceFiles().length}`);
      const defAbs = defFileRel ? join(a.workdir, defFileRel) : null;
      const defSf = defAbs ? project.getSourceFile(defAbs) : null;
      if (!defSf) {
        result.notes.push(`def file not in project: ${defFileRel}`);
      } else {
        // The def that was <old> at defLine is now <new> at (approximately) defLine.
        const defNode = findDefNameNode(Node, defSf, a.new, defLine);
        if (!defNode) {
          result.notes.push(`no declaration named '${a.new}' in ${defFileRel} (def not renamed?)`);
        } else {
          defResolved = true;
          result.defResolved = `${defFileRel}:${defNode.getStartLineNumber()}`;
          // Enumerate references to the TRUE symbol; count per file those reading <new>.
          const seen = new Set();
          for (const refSym of defNode.findReferences()) {
            for (const ref of refSym.getReferences()) {
              const sf = ref.getSourceFile();
              const node = ref.getNode();
              const start = node.getStart();
              const key = `${sf.getFilePath()}:${start}`;
              if (seen.has(key)) continue;
              seen.add(key);
              if (node.getText() !== a.new) continue; // exclude alias refs + unrenamed refs
              const file = rel(sf.getFilePath());
              trueRenamedByFile[file] = (trueRenamedByFile[file] || 0) + 1;
            }
          }
        }
      }
    } catch (e) {
      result.notes.push(`WARN: semantic enumeration degraded: ${e.message}`);
      result.resolveDegraded = true;
    }
  }
  result.trueRenamedByFile = trueRenamedByFile;

  // --- tpSemantic / recall / precision -------------------------------------------
  let tpSemantic = 0;
  for (const [file, gtc] of Object.entries(gtPerFile)) {
    tpSemantic += Math.min(trueRenamedByFile[file] || 0, gtc);
  }
  result.tpSemantic = tpSemantic;
  result.recall = totalGtEditSites === 0 ? 1 : tpSemantic / totalGtEditSites;
  result.precision = introducedTotal === 0 ? (tpSemantic === 0 ? 1 : 1) : tpSemantic / introducedTotal;

  // (3) Correctness gate: build BEFORE typecheck (consumers resolve cross-package
  // via built dist). Bare runs, exit codes read directly.
  if (a.build) {
    result.buildExit = runGate(a.workdir, ["-r", "build"], join(a.out, "build.log"));
    result.typecheckExit = runGate(a.workdir, ["-r", "run", "typecheck"], join(a.out, "typecheck.log"));
  }

  // (4) Outcome.
  if (!defResolved) {
    // The true symbol's definition was not found as <new> in its GT file: the agent
    // failed to apply the rename to the def (or moved/deleted it). Recall is whatever
    // the surviving refs gave (typically 0); flag it loudly.
    result.outcome = "def-missing";
  } else if (a.build && (result.buildExit !== 0 || result.typecheckExit !== 0)) {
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
  return r.status == null ? 1 : r.status;
}

function finish(a, result) {
  writeFileSync(join(a.out, "score.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
}

main();
