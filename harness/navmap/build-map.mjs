// Phase-B idea #1: repo-map prime.
//
// Emit a compact structural outline of the librarian monorepo — per source file,
// the top-level EXPORTED declarations with as-written signatures (params + return
// type taken syntactically, not type-checker-expanded, so they stay short). The
// model is primed with this so it navigates ("redactSecrets is in core/src/redact.ts")
// instead of grep->read->grep->read, which is where the 40-60K of dead context goes.
//
// Reuses the groundtruth ts-morph Project builder (same @librarian/* -> src overlay),
// so "exported" is resolved the same way the reference enumerator resolves it.
//
// Usage: E0_REPO_ROOT=/tmp/e0/librarian-refs node build-map.mjs [--out FILE]
import { buildProject, rel, REPO_ROOT, Node } from "../groundtruth/project.mjs";
import { writeFileSync } from "node:fs";

function arg(n, d) { const i = process.argv.indexOf("--" + n); return i >= 0 ? process.argv[i + 1] : d; }
const OUT = arg("out");
// Scope: by default map the library ENGINE (packages/*) and skip leaf consumers
// (apps/*, integrations/*) — an architectural boundary, NOT per-question selection.
// --all maps every workspace member.
const ALL = process.argv.includes("--all");
const inScope = (relPath) => ALL || relPath.startsWith("packages/");
// Two-level map (iter 2): also emit a names-only "level 1" prime — per file, just the
// exported symbol NAMES (no signatures, no line numbers), comma-packed. The model uses
// it as a cheap searchable index ("where is applyOperations?") then calls map_expand(file)
// for the full signatures+lines on demand. Keeps the system-prompt floor small.
const L1_OUT = arg("level1-out");

// As-written parameter list: `(a: string, b?: number)` from syntax, truncated.
function paramText(decl) {
  try {
    const ps = decl.getParameters().map((p) => p.getText().replace(/\s+/g, " "));
    let s = "(" + ps.join(", ") + ")";
    if (s.length > 120) s = s.slice(0, 117) + "…)";
    return s;
  } catch { return "(…)"; }
}
function retText(decl) {
  try { const n = decl.getReturnTypeNode(); return n ? ": " + n.getText().replace(/\s+/g, " ").slice(0, 60) : ""; }
  catch { return ""; }
}

// Format one exported declaration into a single compact line, or null to skip.
function sig(name, decl) {
  if (Node.isFunctionDeclaration(decl)) return `fn ${name}${paramText(decl)}${retText(decl)}`;
  if (Node.isClassDeclaration(decl)) {
    const methods = decl.getMethods().filter((m) => !m.hasModifier?.("private")).map((m) => m.getName());
    const m = methods.length ? ` { ${methods.slice(0, 12).join(", ")}${methods.length > 12 ? ", …" : ""} }` : "";
    return `class ${name}${m}`;
  }
  if (Node.isInterfaceDeclaration(decl)) return `interface ${name}`;
  if (Node.isTypeAliasDeclaration(decl)) return `type ${name}`;
  if (Node.isEnumDeclaration(decl)) return `enum ${name}`;
  if (Node.isVariableDeclaration(decl)) {
    const init = decl.getInitializer();
    if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) {
      return `fn ${name}${paramText(init)}${retText(init)}`;
    }
    const tn = decl.getTypeNode();
    return `const ${name}${tn ? ": " + tn.getText().replace(/\s+/g, " ").slice(0, 50) : ""}`;
  }
  // namespaces, module decls, etc.
  return `export ${name}`;
}

const { project } = buildProject();

// Collect: file -> [line]. Only files with at least one export. Skip test/spec files
// (they aren't navigation targets for comprehension Qs and would bloat the map).
const byFile = new Map();
const namesByFile = new Map();
for (const sf of project.getSourceFiles()) {
  const fp = sf.getFilePath();
  if (/\.(test|spec)\.[mc]?tsx?$/.test(fp) || /\/__tests__\//.test(fp)) continue;
  const exported = sf.getExportedDeclarations();
  const lines = [];
  const names = [];
  const seen = new Set();
  for (const [name, decls] of exported) {
    for (const decl of decls) {
      // Only declarations that physically live in THIS file (re-exports point elsewhere).
      if (decl.getSourceFile() !== sf) continue;
      const key = name + "|" + decl.getKindName();
      if (seen.has(key)) continue;
      seen.add(key);
      let ln = 0; try { ln = decl.getStartLineNumber(); } catch {}
      const tag = ln ? `L${String(ln).padStart(4)} ` : "      ";
      try { lines.push("  " + tag + sig(name, decl)); } catch { lines.push(`  ${tag}export ${name}`); }
      if (!names.includes(name)) names.push(name);
    }
  }
  const r = rel(fp);
  if (lines.length && inScope(r)) { byFile.set(r, lines.sort()); namesByFile.set(r, names.sort()); }
}

// Group by package for readability; sort files within.
const files = [...byFile.keys()].sort();
const out = [];
out.push(`# Repo map — ${rel(REPO_ROOT) || REPO_ROOT} (exported top-level symbols per source file)`);
out.push(`# Lnnn = definition line (jump there with the 'view' tool). fn=function/arrow-const;`);
out.push(`# class lists method names; interface/type/enum/const named. Re-exports omitted (shown where defined).`);
out.push("");
let curPkg = null;
for (const f of files) {
  const pkg = f.split("/src/")[0];
  if (pkg !== curPkg) { out.push(`\n## ${pkg}`); curPkg = pkg; }
  out.push(`\n${f}`);
  out.push(...byFile.get(f));
}
const text = out.join("\n") + "\n";

const approxTokens = Math.round(text.length / 4);
if (OUT) { writeFileSync(OUT, text); process.stderr.write(`wrote ${OUT}\n`); }
else if (!L1_OUT) process.stdout.write(text);
process.stderr.write(`[map] files=${files.length} chars=${text.length} ~tokens=${approxTokens}\n`);

// Level-1 names-only prime (two-level map).
if (L1_OUT) {
  const l1 = [];
  l1.push(`# Repo index (level 1) — ${rel(REPO_ROOT) || REPO_ROOT}: exported symbol NAMES per file.`);
  l1.push(`# Find a symbol here, then call map_expand("<file>") for signatures + line numbers, then view() the code.`);
  l1.push("");
  let pkg = null;
  for (const f of files) {
    const p = f.split("/src/")[0];
    if (p !== pkg) { l1.push(`\n## ${p}`); pkg = p; }
    l1.push(`${f}: ${namesByFile.get(f).join(", ")}`);
  }
  const l1text = l1.join("\n") + "\n";
  writeFileSync(L1_OUT, l1text);
  process.stderr.write(`[map-l1] wrote ${L1_OUT} chars=${l1text.length} ~tokens=${Math.round(l1text.length / 4)}\n`);
}
