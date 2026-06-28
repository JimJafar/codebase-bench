// Apply a position-based rename to EXACTLY the ts-morph reference set, in a
// target (copy) repo. Validates the ground-truth set the strong way: a complete
// application must build + typecheck GREEN; omitting any one site must go RED.
//
// Usage:
//   node apply-rename.mjs --gt <gt.json> --repo <dir> --old <Name> --new <Name2> \
//        [--omit file:line:col[,file:line:col...]] [--only-token]
//
// Every edited site must currently contain the literal --old token at (line,col);
// the script asserts this and aborts otherwise. Sites whose token is not --old
// (e.g. alias-binding entries like `searchVaultReferences`) are skipped unless the
// token matches; with --only-token (default on) only exact-token sites are edited.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function args(argv) {
  const a = { omit: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--gt") a.gt = argv[++i];
    else if (k === "--repo") a.repo = argv[++i];
    else if (k === "--old") a.old = argv[++i];
    else if (k === "--new") a.new = argv[++i];
    else if (k === "--omit") for (const x of argv[++i].split(",")) a.omit.add(x.trim());
  }
  if (!a.gt || !a.repo || !a.old || !a.new) {
    console.error("usage: node apply-rename.mjs --gt <gt.json> --repo <dir> --old <Name> --new <Name2> [--omit f:l:c,...]");
    process.exit(2);
  }
  return a;
}

const a = args(process.argv.slice(2));
const gt = JSON.parse(readFileSync(a.gt, "utf8"));
const oldLen = a.old.length;

// group reference sites by file
const byFile = new Map();
let skippedNonToken = 0;
let omitted = 0;
for (const r of gt.references) {
  const key = `${r.file}:${r.line}:${r.col}`;
  if (a.omit.has(key)) { omitted++; continue; }
  if (r.text !== a.old) { skippedNonToken++; continue; } // e.g. alias binding/usage token
  if (!byFile.has(r.file)) byFile.set(r.file, []);
  byFile.get(r.file).push(r);
}

let edited = 0;
for (const [file, sites] of byFile) {
  const abs = join(a.repo, file);
  const lines = readFileSync(abs, "utf8").split("\n");
  // apply per-line, descending column, so earlier edits don't shift later ones
  const byLine = new Map();
  for (const s of sites) {
    if (!byLine.has(s.line)) byLine.set(s.line, []);
    byLine.get(s.line).push(s);
  }
  for (const [ln, ss] of byLine) {
    ss.sort((x, y) => y.col - x.col);
    let text = lines[ln - 1];
    for (const s of ss) {
      const at = text.slice(s.col - 1, s.col - 1 + oldLen);
      if (at !== a.old) {
        console.error(`ABORT: expected '${a.old}' at ${file}:${ln}:${s.col} but found '${at}'`);
        process.exit(1);
      }
      text = text.slice(0, s.col - 1) + a.new + text.slice(s.col - 1 + oldLen);
      edited++;
    }
    lines[ln - 1] = text;
  }
  writeFileSync(abs, lines.join("\n"));
}

console.error(
  `[apply-rename] edited ${edited} sites across ${byFile.size} files; omitted ${omitted}; skipped(non-token) ${skippedNonToken}`
);
