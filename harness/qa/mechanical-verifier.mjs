// Mechanical verifier (review §4.2) — the harness is the skeptic, because the model can't be
// (forced-verify.md: 0 gap-verdicts across 5 questions from Qwen in the verifier seat).
//
// Core idea: Qwen's misses are "unverified completeness" over enumerable sets, and the pooled
// analysis (pooled-analysis.md §2) shows the five deterministic misses are all ONE HOP from
// symbols the answers DID cite, in the substrate's reference graph:
//   body-ref : referenced inside a cited symbol's declaration   (validateOne -> MUTATES_SOURCE, touchesProtected)
//   caller   : references >=2 cited symbols, exported            (runCuration -> validateOperations+applyOperations)
//   sibling  : exported from the same file as a cited symbol     (authenticateMcp ~ resolveAllowNoAuth)
//
// So: enumerate the one-hop neighbourhood of the answer's cited set over the dictionary,
// rank, cap, and hand the model a concrete gap list to check. Deterministic — no LLM judges,
// no corpus/rubric information leaks into candidate generation (only the public dictionary
// and the substrate itself). Expansion is gated to ANCHOR-grade symbols (document frequency
// over the index <= --max-df, default 16): the dictionary is bimodal, and expanding from
// generic identifiers (`input` df=187, `title` df=155) floods the list with routers/stores,
// while rubric-grade symbols sit at df 2-6. Misses that are two hops out (a whole missed
// branch, e.g. intakeInboxItem behind missed applyIntakeJudgment) surface when the caller
// re-runs after folding in round-1 candidates (--assume-cited) — the natural shape of the
// §5.B revise loop; `evaluate` reports both round-1 and fixpoint gap-recall.
//
//   node mechanical-verifier.mjs index    --substrate DIR --index-out FILE
//   node mechanical-verifier.mjs verify   --answer FILE (--index FILE | --substrate DIR) [--max 15] [--json]
//   node mechanical-verifier.mjs evaluate --runs-root DIR (--index FILE | --substrate DIR) [--max 15]
//
// `evaluate` replays every committed run: candidates from the run's own transcript, graded
// against the per-symbol misses recorded in its qa-score.json. Zero GPU.
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

function arg(n, d) { const i = process.argv.indexOf("--" + n); return i >= 0 ? process.argv[i + 1] : d; }
function flag(n) { return process.argv.includes("--" + n); }
const CMD = process.argv[2];
const DICTFILE = arg("dict", join(HERE, "symbol-dict.txt"));
const MAX = +arg("max", 15);
const MAX_DF = +arg("max-df", 16);

const DICT = new Set(readFileSync(DICTFILE, "utf8").split("\n").map((s) => s.trim()).filter(Boolean));
const tokens = (text) => new Set(text.match(/[A-Za-z0-9_]+/g) ?? []);

// ---------------------------------------------------------------- index build
async function buildIndex(substrate) {
  process.env.E0_REPO_ROOT = resolve(substrate);
  const { buildProject, Node } = await import("../groundtruth/project.mjs");
  const { project } = buildProject();
  const root = resolve(substrate);
  const decls = [];
  for (const sf of project.getSourceFiles()) {
    const fp = sf.getFilePath();
    if (!fp.startsWith(root)) continue;
    const relFile = fp.slice(root.length + 1);
    // names exported from this module (incl. `export {x}` and re-exports)
    let exported = new Set();
    try { exported = new Set([...sf.getExportedDeclarations().keys()]); } catch { /* resolution errors: leave empty */ }
    sf.forEachDescendant((node) => {
      let name = null, kind = null;
      if (Node.isFunctionDeclaration(node)) { name = node.getName(); kind = "function"; }
      else if (Node.isVariableDeclaration(node) && Node.isIdentifier(node.getNameNode())) { name = node.getName(); kind = "variable"; }
      else if (Node.isClassDeclaration(node)) { name = node.getName(); kind = "class"; }
      else if (Node.isInterfaceDeclaration(node)) { name = node.getName(); kind = "interface"; }
      else if (Node.isTypeAliasDeclaration(node)) { name = node.getName(); kind = "type"; }
      else if (Node.isEnumDeclaration(node)) { name = node.getName(); kind = "enum"; }
      else if (Node.isMethodDeclaration(node)) { name = node.getName(); kind = "method"; }
      else if (Node.isGetAccessorDeclaration(node) || Node.isSetAccessorDeclaration(node)) { name = node.getName(); kind = "accessor"; }
      if (!name || !DICT.has(name)) return;
      const refs = new Set();
      node.forEachDescendant((d) => {
        if (Node.isIdentifier(d)) {
          const t = d.getText();
          if (t !== name && DICT.has(t)) refs.add(t);
        }
      });
      decls.push({
        name, kind, file: relFile, line: node.getStartLineNumber(),
        exported: exported.has(name),
        refs: [...refs].sort(),
      });
    });
  }
  return { substrate: root, declCount: decls.length, decls };
}

async function loadIndex() {
  const idxFile = arg("index");
  if (idxFile) return JSON.parse(readFileSync(idxFile, "utf8"));
  const substrate = arg("substrate");
  if (!substrate) { console.error("need --index FILE or --substrate DIR"); process.exit(64); }
  return buildIndex(substrate);
}

// ------------------------------------------------------------- candidate gen
// df(name) = declarations defining OR referencing the name. The dictionary is bimodal:
// specific symbols (validateOne, runCuration, MUTATES_SOURCE) sit at df 2-6, generic
// identifiers (input, config, title) at df 30-190. Expansion only ever starts from
// ANCHOR-grade cited symbols (df <= maxDf) and only proposes anchor-grade candidates —
// otherwise every router that mentions `input` twice floods the list. Pure substrate
// statistic; no corpus/rubric information involved.
function buildDf(index) {
  const df = new Map();
  const bump = (n) => df.set(n, (df.get(n) ?? 0) + 1);
  for (const d of index.decls) { bump(d.name); for (const r of new Set(d.refs)) bump(r); }
  return df;
}

function candidatesFor(answerText, index, { max = MAX, maxDf = MAX_DF, extraCited = [] } = {}) {
  index._df ??= buildDf(index);
  const df = index._df;
  // occurrence counts, not just membership: the answer's own emphasis identifies its
  // central symbols (cur-3 mentions validateOne ~10x, incidental anchors once), and a
  // candidate hanging off an emphasized anchor beats one hanging off a passing mention.
  const occRaw = new Map();
  for (const t of answerText.match(/[A-Za-z0-9_]+/g) ?? []) if (DICT.has(t)) occRaw.set(t, (occRaw.get(t) ?? 0) + 1);
  const cited = new Set(occRaw.keys());
  // prose guard: `grooming`/`intake`/`evidence` are dict symbols AND English words, so raw
  // counts in an answer measure prose, not code emphasis. Only code-shaped names (an
  // uppercase letter, digit or underscore) carry their count; bare lowercase words cap at 1.
  const codeShaped = (n) => /[A-Z0-9_]/.test(n);
  const occ = new Map([...occRaw].map(([n, k]) => [n, codeShaped(n) ? k : Math.min(k, 1)]));
  for (const s of extraCited) { cited.add(s); occ.set(s, Math.max(occ.get(s) ?? 0, 2)); }
  // hub symbols (createLibrarianStore df=29) are legitimate gaps, so candidates get a
  // looser gate than anchors; rarity is handled by the df tie-break, not exclusion.
  const candMaxDf = 3 * maxDf;
  // organically-cited hubs don't expand (too noisy), but a hub the VERIFIER proposed and
  // the caller folded back in (extraCited) earned expansion: its body-refs are precisely
  // the next gaps (createLibrarianStore -> commitAll/writeText).
  const anchors = new Set([
    ...[...cited].filter((n) => (df.get(n) ?? 0) <= maxDf),
    ...extraCited.filter((n) => (df.get(n) ?? 0) <= candMaxDf),
  ]);
  const anchorDecls = index.decls.filter((d) => anchors.has(d.name));
  const grade = (n) => !cited.has(n) && (df.get(n) ?? 0) <= candMaxDf;
  const byName = new Map(); // name -> {classes:Set, links:Set<anchorName>, byClass:{cls:Set<anchor>}}
  const add = (name, cls, anchor) => {
    let e = byName.get(name);
    if (!e) { e = { classes: new Set(), links: new Set(), byClass: { "body-ref": new Set(), caller: new Set(), sibling: new Set() } }; byName.set(name, e); }
    e.classes.add(cls);
    e.links.add(anchor);
    e.byClass[cls].add(anchor);
  };
  const anchorsByFile = new Map();
  for (const d of anchorDecls) {
    if (!anchorsByFile.has(d.file)) anchorsByFile.set(d.file, new Set());
    anchorsByFile.get(d.file).add(d.name);
    for (const r of d.refs) if (grade(r)) add(r, "body-ref", d.name);
  }
  for (const d of index.decls) {
    if (!grade(d.name)) continue;
    if (d.exported) for (const l of d.refs.filter((r) => anchors.has(r))) add(d.name, "caller", l);
    for (const a of anchorsByFile.get(d.file) ?? []) if (a !== d.name) add(d.name, "sibling", a);
  }
  // best decl per candidate name, for location info (prefer exported)
  const declOf = (name) => {
    const ds = index.decls.filter((d) => d.name === name);
    return ds.find((d) => d.exported) ?? ds[0] ?? null;
  };
  // per-class weighting: a caller that references several discussed anchors is the
  // strongest evidence (missed orchestrators: runCuration, applyOperations), so caller
  // links SUM; a body-ref inside one heavily-discussed anchor is one strong signal, so
  // body-ref takes the MAX linking anchor; co-location is the weakest, so sibling takes
  // half the file's best anchor and never stacks across a file's anchor count.
  const o = (l) => occ.get(l) ?? 0;
  const maxOcc = (set) => Math.max(0, ...[...set].map(o));
  const ranked = [...byName.entries()]
    .map(([name, e]) => ({
      name, classes: [...e.classes].sort(), decl: declOf(name), df: df.get(name) ?? 0,
      links: [...e.links].sort((x, y) => o(y) - o(x)),
      weight: maxOcc(e.byClass["body-ref"]) + [...e.byClass.caller].reduce((s, l) => s + o(l), 0) + 0.5 * maxOcc(e.byClass.sibling),
    }))
    .sort((a, b) => b.weight - a.weight || a.df - b.df || a.name.localeCompare(b.name));
  return { cited, anchors, candidates: ranked.slice(0, max), totalBeforeCap: ranked.length };
}

function gapPrompt(candidates) {
  const lines = candidates.map((c) => {
    const loc = c.decl ? `${c.decl.file}:${c.decl.line}` : "?";
    return `- ${c.name} (${loc}) — related via ${c.classes.join("+")} of ${c.links.slice(0, 4).join(", ")}`;
  });
  return `The following codebase symbols are directly related to symbols your answer names, but your answer never mentions them. For EACH one, check the code and decide: does it belong in a complete answer? Fold in the ones that do; briefly note why any do not belong.\n${lines.join("\n")}`;
}

// -------------------------------------------------------------------- verify
async function cmdVerify() {
  const answerFile = arg("answer");
  if (!answerFile) { console.error("need --answer FILE"); process.exit(64); }
  const index = await loadIndex();
  const extraCited = (arg("assume-cited", "") || "").split(",").filter(Boolean); // for revise-loop re-runs
  const { cited, anchors, candidates, totalBeforeCap } = candidatesFor(readFileSync(answerFile, "utf8"), index, { extraCited });
  const out = {
    answer: answerFile, citedDictCount: cited.size, anchorCount: anchors.size, totalBeforeCap,
    candidates: candidates.map((c) => ({ symbol: c.name, kind: c.decl?.kind, file: c.decl?.file, line: c.decl?.line, classes: c.classes, links: c.links })),
  };
  const outFile = arg("out");
  if (outFile) writeFileSync(outFile, JSON.stringify(out, null, 2) + "\n");
  if (flag("json")) console.log(JSON.stringify(out, null, 2));
  else console.log(gapPrompt(candidates));
}

// ------------------------------------------------------------------ evaluate
async function cmdEvaluate() {
  const runsRoot = arg("runs-root", join(HERE, "..", "aisdk", "runs"));
  const index = await loadIndex();
  const rows = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (!statSync(p).isDirectory()) continue;
      if (existsSync(join(p, "qa-score.json"))) rows.push(p); else walk(p);
    }
  };
  walk(runsRoot);
  console.log(`evaluating ${rows.length} committed runs against their own recorded misses (cap ${MAX}, max-df ${MAX_DF})\n`);
  console.log(`round1 = one verifier pass on the answer; fixpoint = passes re-run with prior`);
  console.log(`candidates assumed folded in (what the §5.B revise loop does), <=3 rounds\n`);
  const agg = {}; // set/arm -> {missTot, r1, fx, cands, runs}
  const perMiss = new Map(); // "qid sym" -> [{r1, fx}]
  for (const p of rows) {
    const sc = JSON.parse(readFileSync(join(p, "qa-score.json"), "utf8"));
    // the answer the scorer graded: transcript.txt (final answer text for QA runs)
    const tfile = join(p, "transcript.txt");
    if (!existsSync(tfile)) continue;
    const text = readFileSync(tfile, "utf8");
    const rounds = [];
    let assumed = [];
    for (let r = 0; r < 3; r++) {
      const { candidates } = candidatesFor(text, index, { extraCited: assumed });
      const names = candidates.map((c) => c.name);
      if (!names.length || names.every((n) => assumed.includes(n))) break;
      rounds.push(new Set(names));
      assumed = [...new Set([...assumed, ...names])];
    }
    const r1names = rounds[0] ?? new Set();
    const fxnames = new Set(assumed);
    const rel = p.slice(runsRoot.length + 1).split("/");
    const key = rel.slice(0, -1).join("/") + " " + rel.at(-1).split("-").at(-1);
    agg[key] ??= { missTot: 0, r1: 0, fx: 0, cands: 0, runs: 0 };
    agg[key].runs++; agg[key].cands += r1names.size;
    for (const m of sc.missed) {
      agg[key].missTot++;
      const r1 = r1names.has(m), fx = fxnames.has(m);
      if (r1) agg[key].r1++;
      if (fx) agg[key].fx++;
      const pm = `${sc.qid} ${m}`;
      if (!perMiss.has(pm)) perMiss.set(pm, []);
      perMiss.get(pm).push({ r1, fx });
    }
  }
  console.log(`${"set/arm".padEnd(40)} runs  cand/run   gap-recall@r1   gap-recall@fixpoint`);
  let T = 0, C1 = 0, CF = 0;
  for (const k of Object.keys(agg).sort()) {
    const a = agg[k];
    T += a.missTot; C1 += a.r1; CF += a.fx;
    const f = (n) => a.missTot ? `${String(n).padStart(2)}/${String(a.missTot).padEnd(2)} = ${(n / a.missTot).toFixed(2)}` : "     -    ";
    console.log(`${k.padEnd(40)} ${String(a.runs).padStart(4)}  ${(a.cands / a.runs).toFixed(1).padStart(8)}   ${f(a.r1)}    ${f(a.fx)}`);
  }
  console.log(`\nOVERALL gap-recall: round1 ${C1}/${T} = ${(C1 / T).toFixed(3)}   fixpoint ${CF}/${T} = ${(CF / T).toFixed(3)}`);
  const det = ["cur-1 intakeInboxItem", "cur-1 runCuration", "cur-3 MUTATES_SOURCE", "cur-3 touchesProtected", "mcp-5 resolveAllowNoAuth"];
  console.log(`\nACID TEST — the five deterministic misses (pooled-analysis.md §2), caught r1/fixpoint over occurrences:`);
  for (const d of det) {
    const v = perMiss.get(d) ?? [];
    console.log(`  ${d.padEnd(36)} r1 ${v.filter((x) => x.r1).length}/${v.length}   fixpoint ${v.filter((x) => x.fx).length}/${v.length}`);
  }
  console.log(`\nper-(qid,miss) catch rates (misses seen >=2 times, r1/fx):`);
  for (const [k, v] of [...perMiss.entries()].sort()) {
    if (v.length >= 2) console.log(`  ${k.padEnd(44)} ${v.filter((x) => x.r1).length}/${v.length}  ${v.filter((x) => x.fx).length}/${v.length}`);
  }
}

// ---------------------------------------------------------------------- main
if (CMD === "index") {
  const substrate = arg("substrate");
  if (!substrate) { console.error("need --substrate DIR"); process.exit(64); }
  const index = await buildIndex(substrate);
  const out = arg("index-out", "verifier-index.json");
  writeFileSync(out, JSON.stringify(index) + "\n");
  console.log(`indexed ${index.declCount} dict-symbol declarations -> ${out}`);
} else if (CMD === "verify") await cmdVerify();
else if (CMD === "evaluate") await cmdEvaluate();
else { console.error("usage: mechanical-verifier.mjs index|verify|evaluate [options]"); process.exit(64); }
