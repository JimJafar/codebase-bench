// Reconcile the semantic ts-morph reference set against the naive ripgrep set.
//
// Usage: node reconcile.mjs <gt.json> <rg.txt>
//   gt.json : output of enumerate-refs.mjs (--out)
//   rg.txt  : output of ripgrep-refs.sh ("file:line:col" per line)
//
// Prints: intersection count, only-in-ts-morph (grep MISSED), only-in-ripgrep
// (grep FALSE POSITIVE), each with the source line for explanation.
import { readFileSync } from "node:fs";
import { REPO_ROOT } from "./project.mjs";

const [, , gtPath, rgPath] = process.argv;
if (!gtPath || !rgPath) {
  console.error("usage: node reconcile.mjs <gt.json> <rg.txt>");
  process.exit(2);
}

const gt = JSON.parse(readFileSync(gtPath, "utf8"));
const rgLines = readFileSync(rgPath, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);

const key = (f, l, c) => `${f}:${l}:${c}`;

const gtMap = new Map();
for (const r of gt.references) gtMap.set(key(r.file, r.line, r.col), r);

const rgMap = new Map();
for (const line of rgLines) {
  const m = line.match(/^(.*):(\d+):(\d+)$/);
  if (!m) continue;
  rgMap.set(key(m[1], Number(m[2]), Number(m[3])), { file: m[1], line: Number(m[2]), col: Number(m[3]) });
}

function srcLine(file, line) {
  try {
    return readFileSync(`${REPO_ROOT}/${file}`, "utf8").split("\n")[line - 1]?.trim() ?? "";
  } catch {
    return "<unreadable>";
  }
}

const onlyTs = [...gtMap.keys()].filter((k) => !rgMap.has(k));
const onlyRg = [...rgMap.keys()].filter((k) => !gtMap.has(k));
const both = [...gtMap.keys()].filter((k) => rgMap.has(k));

console.log(`symbol: ${gt.symbol}`);
console.log(`ts-morph set: ${gtMap.size}   ripgrep set: ${rgMap.size}   intersection: ${both.length}`);
console.log(`\n--- ONLY in ts-morph (${onlyTs.length}) = grep MISSED these real references ---`);
for (const k of onlyTs.sort()) {
  const r = gtMap.get(k);
  console.log(`  [${r.kind}] ${k}  |  ${srcLine(r.file, r.line)}`);
}
console.log(`\n--- ONLY in ripgrep (${onlyRg.length}) = grep FALSE POSITIVES (decoys/comments/strings/aliases) ---`);
for (const k of onlyRg.sort()) {
  const r = rgMap.get(k);
  console.log(`  ${k}  |  ${srcLine(r.file, r.line)}`);
}
