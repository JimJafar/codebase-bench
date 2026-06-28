// Ground-truth reference-set enumerator for the E0 probe.
//
// Given a symbol's definition (file + name), build a ts-morph Project over ALL
// librarian package `src/**` with a `@librarian/*` -> src `paths` overlay (see
// project.mjs), then emit the canonical reference set as JSON:
//   [{ file, line, col, kind, text }]
// where kind in {definition, import, usage, re-export}.
//
// Deterministic + re-runnable: output is sorted by (file, line, col).
//
// Usage:
//   node enumerate-refs.mjs --file packages/core/src/grooming-redaction.ts --name redactSecrets
//   node enumerate-refs.mjs --file <rel-or-abs> --name <Symbol> [--line N] [--out refs.json]
//
// --line disambiguates when the name is declared more than once in --file.

import { buildProject, rel, REPO_ROOT } from "./project.mjs";
import { Node } from "ts-morph";
import { writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--file") a.file = argv[++i];
    else if (k === "--name") a.name = argv[++i];
    else if (k === "--line") a.line = Number(argv[++i]);
    else if (k === "--out") a.out = argv[++i];
    else if (k === "--quiet") a.quiet = true;
  }
  if (!a.file || !a.name) {
    console.error("usage: node enumerate-refs.mjs --file <path> --name <Symbol> [--line N] [--out file.json] [--quiet]");
    process.exit(2);
  }
  return a;
}

function absFile(f) {
  if (isAbsolute(f)) return f;
  if (f.startsWith("packages/") || f.startsWith("apps/") || f.startsWith("integrations/"))
    return join(REPO_ROOT, f);
  return join(process.cwd(), f);
}

// Find the authoritative definition name-node for `name` in `file`.
function findDefNameNode(sourceFile, name, line) {
  const candidates = [];
  // exported declarations (functions, classes, variables, types, interfaces, enums)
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
  // Fall back to any named declaration (covers non-exported locals if asked).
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
  if (candidates.length > 1 && line == null) {
    console.error(
      `[enumerate] WARN ${candidates.length} declarations named '${name}' in ${rel(sourceFile.getFilePath())} at lines ${candidates
        .map((c) => c.getStartLineNumber())
        .join(", ")}; using first. Pass --line to disambiguate.`
    );
  }
  return candidates[0];
}

// Classify a single reference entry into {definition, import, usage, re-export}.
function classify(ref) {
  const node = ref.getNode();
  if (ref.isDefinition()) return "definition";

  // Walk up to find import/export context.
  let p = node.getParent();
  while (p) {
    if (Node.isImportSpecifier(p) || Node.isImportClause(p) || Node.isNamespaceImport(p)) return "import";
    if (Node.isExportSpecifier(p)) {
      // `export { X } from "..."` (re-export) OR `export { X }` (local re-export of an import)
      return "re-export";
    }
    if (Node.isExportDeclaration(p)) return "re-export";
    // stop climbing once we leave the small import/export header region
    if (Node.isStatement(p) || Node.isSourceFile(p)) break;
    p = p.getParent();
  }
  return "usage";
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { project, entries } = buildProject();
  if (!args.quiet) {
    console.error(`[enumerate] paths overlay: ${entries.length} entries; project files: ${project.getSourceFiles().length}`);
  }

  const defAbs = absFile(args.file);
  const sourceFile = project.getSourceFile(defAbs);
  if (!sourceFile) {
    console.error(`[enumerate] ERROR: ${defAbs} not in project. Is it under a workspace src/?`);
    process.exit(1);
  }
  const nameNode = findDefNameNode(sourceFile, args.name, args.line);
  if (!nameNode) {
    console.error(`[enumerate] ERROR: no declaration named '${args.name}' found in ${rel(defAbs)}`);
    process.exit(1);
  }
  if (!args.quiet) {
    console.error(
      `[enumerate] symbol '${args.name}' def @ ${rel(sourceFile.getFilePath())}:${nameNode.getStartLineNumber()}`
    );
  }

  const out = [];
  const seen = new Set();
  for (const refSym of nameNode.findReferences()) {
    for (const ref of refSym.getReferences()) {
      const sf = ref.getSourceFile();
      const node = ref.getNode();
      const start = node.getStart();
      const { line, column } = sf.getLineAndColumnAtPos(start);
      const key = `${sf.getFilePath()}:${line}:${column}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        file: rel(sf.getFilePath()),
        line,
        col: column,
        kind: classify(ref),
        text: node.getText(),
        lineText: sf.getFullText().split("\n")[line - 1]?.trim() ?? "",
      });
    }
  }

  out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.col - b.col));

  const result = {
    symbol: args.name,
    definition: `${rel(sourceFile.getFilePath())}:${nameNode.getStartLineNumber()}`,
    count: out.length,
    byKind: out.reduce((m, r) => ((m[r.kind] = (m[r.kind] ?? 0) + 1), m), {}),
    byPackage: out.reduce((m, r) => {
      const pk = (r.file.match(/^(packages|apps|integrations)\/[^/]+/) || ["?"])[0];
      m[pk] = (m[pk] ?? 0) + 1;
      return m;
    }, {}),
    references: out,
  };

  const json = JSON.stringify(result, null, 2);
  if (args.out) {
    writeFileSync(args.out, json + "\n");
    console.error(`[enumerate] wrote ${out.length} references -> ${args.out}`);
  } else {
    console.log(json);
  }
}

main();
