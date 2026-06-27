// Survey candidate symbols: high fan-out + grep-hostile exported symbols from
// packages/core/src. Reports fan-out, cross-package spread, and grep-hostility
// evidence (name collisions / decoys, aliased imports, barrel re-export).
import { buildProject, rel, REPO_ROOT } from "./project.mjs";
import { Node } from "ts-morph";

const { project } = buildProject();
const files = project.getSourceFiles();

const CORE_SRC = `${REPO_ROOT}/packages/core/src`;
const coreIndex = project.getSourceFileOrThrow(`${CORE_SRC}/index.ts`);

function pkgOf(path) {
  const m = path.match(/\/(packages|apps|integrations)\/([^/]+)\//);
  return m ? `${m[1]}/${m[2]}` : "?";
}

// 1) Build a project-wide map name -> [declaration files] to detect collisions.
const nameDecls = new Map();
for (const sf of files) {
  for (const [name, decls] of sf.getExportedDeclarations()) {
    for (const d of decls) {
      const fp = d.getSourceFile().getFilePath();
      if (!nameDecls.has(name)) nameDecls.set(name, new Set());
      nameDecls.get(name).add(fp);
    }
  }
  // also local (non-exported) declarations that could be decoys for grep
  for (const fn of sf.getFunctions()) { const n = fn.getName(); if (n){ if(!nameDecls.has(n)) nameDecls.set(n,new Set()); nameDecls.get(n).add(sf.getFilePath()); } }
  for (const cl of sf.getClasses()) { const n = cl.getName(); if (n){ if(!nameDecls.has(n)) nameDecls.set(n,new Set()); nameDecls.get(n).add(sf.getFilePath()); } }
}

// 2) Public core symbols = exported declarations of core/index.ts.
const coreExports = coreIndex.getExportedDeclarations();

const rows = [];
for (const [name, decls] of coreExports) {
  // pick the declaration that lives in core/src (the authoritative def)
  const def = decls.find((d) => d.getSourceFile().getFilePath().startsWith(CORE_SRC)) ?? decls[0];
  if (!def) continue;
  const defFile = def.getSourceFile().getFilePath();
  // a findable identifier node for findReferences
  let nameNode = null;
  if (typeof def.getNameNode === "function") nameNode = def.getNameNode();
  if (!nameNode && typeof def.getNameNodes === "function") nameNode = def.getNameNodes()?.[0];
  if (!nameNode) continue;

  let refNodes = [];
  try {
    const refs = nameNode.findReferences();
    for (const r of refs) for (const ref of r.getReferences()) refNodes.push(ref);
  } catch { continue; }

  const refFiles = new Set(refNodes.map((r) => r.getSourceFile().getFilePath()));
  const pkgs = new Set([...refFiles].map(pkgOf));
  const aliasImports = refNodes.filter((r) => {
    const n = r.getNode();
    const p = n.getParent();
    return Node.isImportSpecifier(p) && p.getAliasNode();
  }).length;

  const collisionFiles = [...(nameDecls.get(name) ?? [])].filter((f) => f !== defFile);
  rows.push({
    name,
    def: rel(defFile),
    refCount: refNodes.length,
    refFiles: refFiles.size,
    pkgs: pkgs.size,
    pkgList: [...pkgs].sort().join(","),
    aliasImports,
    collisions: collisionFiles.length,
    collisionFiles: collisionFiles.map(rel),
  });
}

// Rank: prefer cross-package spread, then collisions, then fan-out.
rows.sort((a, b) => b.pkgs - a.pkgs || b.collisions - a.collisions || b.refCount - a.refCount);

console.log("\n=== TOP FAN-OUT (cross-package) ===");
for (const r of rows.slice(0, 25)) {
  console.log(
    `${r.name.padEnd(28)} refs=${String(r.refCount).padStart(3)} files=${String(r.refFiles).padStart(2)} pkgs=${r.pkgs} alias=${r.aliasImports} collide=${r.collisions}  [${r.pkgList}]  def=${r.def}`
  );
}

console.log("\n=== HAS NAME COLLISION (decoy) + cross-package ===");
for (const r of rows.filter((r) => r.collisions > 0 && r.pkgs >= 2).slice(0, 25)) {
  console.log(
    `${r.name.padEnd(28)} refs=${String(r.refCount).padStart(3)} pkgs=${r.pkgs} alias=${r.aliasImports} collideIn=${JSON.stringify(r.collisionFiles)}`
  );
}

console.log("\n=== HAS ALIASED IMPORT ===");
for (const r of rows.filter((r) => r.aliasImports > 0).slice(0, 25)) {
  console.log(`${r.name.padEnd(28)} refs=${r.refCount} pkgs=${r.pkgs} alias=${r.aliasImports} def=${r.def}`);
}
