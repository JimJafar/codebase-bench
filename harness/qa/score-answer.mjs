// Answer-scorer for the comprehension Q&A corpus.
//
// recall    = required symbols the answer cites / all required symbols  (did it find the answer)
// precision = required symbols cited / ALL codebase symbols cited        (anti-stuffing: name-dropping
//             every symbol tanks precision; a focused correct answer stays high)
//
// "cite" = the symbol NAME appears in the answer with word boundaries (case-sensitive; symbol names
// are case-specific). Required set from the corpus; the codebase symbol dictionary for precision.
//
// CLI: node score-answer.mjs --answer <file> --qid <id> --corpus <corpus.json> --dict <dict.txt> [--out DIR]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

function arg(n, d) { const i = process.argv.indexOf("--" + n); return i >= 0 ? process.argv[i + 1] : d; }
const ANSWER = arg("answer"), QID = arg("qid"), CORPUS = arg("corpus"), DICT = arg("dict"), OUT = arg("out");
if (!ANSWER || !QID || !CORPUS || !DICT) { console.error("need --answer --qid --corpus --dict"); process.exit(64); }

const corpus = JSON.parse(readFileSync(CORPUS, "utf8"));
const q = corpus.questions.find((x) => x.id === QID);
if (!q) { console.error("unknown qid " + QID); process.exit(64); }
const required = [...new Set(q.requiredSymbols.map((s) => s.split("@")[0]))];
const dict = [...new Set(readFileSync(DICT, "utf8").split("\n").map((s) => s.trim()).filter(Boolean))];
const answer = readFileSync(ANSWER, "utf8");

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cites = (name) => new RegExp(`(?<![A-Za-z0-9_])${esc(name)}(?![A-Za-z0-9_])`).test(answer);

const citedRequired = required.filter(cites);
const missed = required.filter((r) => !cites(r));
const citedDict = dict.filter(cites);
const extra = citedDict.filter((d) => !required.includes(d));

const recall = required.length ? citedRequired.length / required.length : 1;
const precision = citedDict.length ? citedRequired.length / citedDict.length : (citedRequired.length ? 1 : 0);

const result = {
  qid: QID, subsystem: q.subsystem, difficulty: q.difficulty,
  recall: +recall.toFixed(4), precision: +precision.toFixed(4),
  requiredTotal: required.length, citedRequiredCount: citedRequired.length,
  citedDictCount: citedDict.length,
  citedRequired, missed, extraCited: extra.slice(0, 40),
};
if (OUT) { mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, "qa-score.json"), JSON.stringify(result, null, 2) + "\n"); }
console.log(JSON.stringify({ qid: QID, recall: result.recall, precision: result.precision, cited: `${citedRequired.length}/${required.length}`, missed, citedDictCount: citedDict.length }, null, 2));
