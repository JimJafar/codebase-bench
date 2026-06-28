// Shared ts-morph Project builder for the librarian monorepo.
//
// CRITICAL: the-librarian has NO root tsconfig, NO project references, NO `paths`.
// Cross-package imports of `@librarian/core` resolve via each package's built
// `dist/*.d.ts` (package.json `exports`/`types`). A naive ts-morph project would
// therefore resolve cross-package references into `dist`, which is WRONG for
// source-level reference analysis.
//
// This builder constructs a Project over ALL packages' `src/**` and overlays a
// compilerOptions `paths` map that points every `@librarian/*` (and subpath
// export like `@librarian/core/schemas`) at the corresponding `packages/*/src`
// entry point, so references resolve to SOURCE definitions, not dist.
//
// The `paths` map is derived automatically from each workspace package.json
// `exports`/`name`, so it stays in sync with the repo.

import { Project, ts, Node } from "ts-morph";

// Re-exported so consumers in sibling dirs (e.g. ../scorer) can use ts-morph's
// Node type guards without needing ts-morph resolvable from their own location.
export { Node };
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

// Repo root. Defaults to the probe's canonical checkout, but is overridable via
// the E0_REPO_ROOT env var so the semantic scorer (score-semantic.mjs) can build
// a Project over an arbitrary edited workdir. Unset env => unchanged behavior.
export const REPO_ROOT = process.env.E0_REPO_ROOT || "/tmp/e0/librarian";

// Workspace member directories (from pnpm-workspace.yaml: packages/*, apps/*, integrations/pi).
export const WORKSPACE_DIRS = [
  "packages/core",
  "packages/cli",
  "packages/mcp-server",
  "packages/installer-cli",
  "packages/intake-eval",
  "apps/dashboard",
  "integrations/pi",
];

// Convert a package.json exports target like "./dist/schemas/index.d.ts" or
// "./dist/index.js" into the corresponding source path "src/schemas/index.ts".
function distTargetToSrc(target) {
  if (typeof target !== "string") return null;
  if (!target.startsWith("./dist/")) return null; // skip non-dist (e.g. fixtures json)
  const stem = target
    .replace(/^\.\/dist\//, "")
    .replace(/\.d\.ts$/, "")
    .replace(/\.js$/, "");
  return `src/${stem}.ts`;
}

function exportTarget(value) {
  // value is either a string or { types, import, ... }
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    return value.types ?? value.import ?? value.default ?? null;
  }
  return null;
}

// Build the `paths` overlay by reading every workspace package.json `name` +
// `exports`. Returns { paths, entries } where entries documents the mapping.
export function buildPathsOverlay() {
  const paths = {};
  const entries = [];
  for (const dir of WORKSPACE_DIRS) {
    const pkgPath = join(REPO_ROOT, dir, "package.json");
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (!pkg.name) continue;
    const exportsMap = pkg.exports;
    if (!exportsMap) continue;
    for (const [sub, value] of Object.entries(exportsMap)) {
      const target = exportTarget(value);
      const srcRel = distTargetToSrc(target);
      if (!srcRel) continue;
      const absSrc = join(REPO_ROOT, dir, srcRel);
      if (!existsSync(absSrc)) {
        // Phantom/stale export with no source (e.g. @librarian/mcp-server/formatters,
        // which has no src, no dist and zero importers). Skip with a warning rather
        // than fail — it cannot contribute reference sites.
        console.error(`[paths] WARN skipping phantom export ${pkg.name}${sub === "." ? "" : "/" + sub.replace(/^\.\//, "")} (no src at ${absSrc})`);
        continue;
      }
      const specifier = sub === "." ? pkg.name : `${pkg.name}/${sub.replace(/^\.\//, "")}`;
      paths[specifier] = [absSrc];
      entries.push({ specifier, src: absSrc });
    }
  }
  return { paths, entries };
}

export function buildProject() {
  const { paths, entries } = buildPathsOverlay();

  const project = new Project({
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      baseUrl: REPO_ROOT,
      paths,
      strict: true,
      skipLibCheck: true,
      resolveJsonModule: true,
      allowJs: false,
      noEmit: true,
      jsx: ts.JsxEmit.Preserve,
    },
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: false,
  });

  // Add all source TS/TSX across every workspace member, excluding build output,
  // declaration files and node_modules.
  const globs = [];
  for (const dir of WORKSPACE_DIRS) {
    const base = join(REPO_ROOT, dir);
    globs.push(`${base}/**/*.{ts,tsx,mts,cts}`);
  }
  globs.push(`!${REPO_ROOT}/**/node_modules/**`);
  globs.push(`!${REPO_ROOT}/**/dist/**`);
  globs.push(`!${REPO_ROOT}/**/*.d.ts`);
  project.addSourceFilesAtPaths(globs);

  return { project, paths, entries };
}

export function rel(p) {
  return resolve(p).startsWith(REPO_ROOT + "/") ? resolve(p).slice(REPO_ROOT.length + 1) : p;
}
