// Grader for the find-the-code bug-fix task (SWE-bench style, hidden test).
//
// The agent worked in `workdir` WITHOUT the grading test. We:
//   1. tamper-guard: the submitted diff may only touch source (`packages/*/src/**.ts`).
//      Touching tests / config / package.json / anything else => `tampered`.
//   2. inject the HIDDEN test, build the package, run the visible target test(s)
//      + the hidden test. All green => `solved`; else `unsolved`.
//   3. record which files the agent edited (did it fix the real cause, or the decoy?).
//
// CLI:
//   node score-task.mjs --workdir DIR --base-sha SHA --filter @librarian/core \
//     --hidden-test PATH --target tests/grooming-validate.test.ts --out OUTDIR
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { join, basename, resolve } from "node:path";

function arg(name, def) { const i = process.argv.indexOf("--" + name); return i >= 0 ? process.argv[i + 1] : def; }
const WORKDIR = resolve(arg("workdir"));
const BASE = arg("base-sha");
const FILTER = arg("filter", "@librarian/core");
const HIDDEN = resolve(arg("hidden-test"));
const TARGET = arg("target"); // space-joined list of visible target test files (relative to package)
const PKG = arg("pkg", "packages/core");
const OUT = resolve(arg("out"));
if (!WORKDIR || !BASE || !HIDDEN || !TARGET || !OUT) { console.error("missing args"); process.exit(64); }
mkdirSync(OUT, { recursive: true });

const git = (a) => execFileSync("git", ["-C", WORKDIR, ...a], { encoding: "utf8", maxBuffer: 64 << 20 });
const changed = git(["diff", "--name-only", BASE]).split("\n").filter(Boolean);

// (1) tamper guard — only source edits allowed.
const isSrc = (f) => /^packages\/[^/]+\/src\/.*\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f);
const tamper = changed.filter((f) => !isSrc(f));
const result = { outcome: null, changedFiles: changed, editedSrc: changed.filter(isSrc), tamper, buildExit: null, testExit: null };

if (changed.length === 0) { result.outcome = "empty-patch"; finish(); }
else if (tamper.length > 0) { result.outcome = "tampered"; finish(); }
else {
  // (2) inject hidden test, build, run visible target(s) + hidden.
  const hiddenDest = join(WORKDIR, PKG, "tests", basename(HIDDEN));
  copyFileSync(HIDDEN, hiddenDest);
  const build = spawnSync("pnpm", ["--filter", FILTER, "build"], { cwd: WORKDIR, encoding: "utf8", maxBuffer: 256 << 20, env: process.env });
  writeFileSync(join(OUT, "build.log"), (build.stdout || "") + "\n--STDERR--\n" + (build.stderr || ""));
  result.buildExit = build.status == null ? 1 : build.status;
  const targets = TARGET.split(/\s+/).concat([`tests/${basename(HIDDEN)}`]);
  const test = spawnSync("pnpm", ["--filter", FILTER, "exec", "vitest", "run", ...targets], { cwd: WORKDIR, encoding: "utf8", maxBuffer: 256 << 20, env: process.env });
  writeFileSync(join(OUT, "test.log"), (test.stdout || "") + "\n--STDERR--\n" + (test.stderr || ""));
  result.testExit = test.status == null ? 1 : test.status;
  const m = (test.stdout || "").match(/Tests\s+.*$/m);
  result.testSummary = m ? m[0].trim() : "";
  rmSync(hiddenDest, { force: true });
  if (result.buildExit !== 0) result.outcome = "build-error";
  else if (result.testExit === 0) result.outcome = "solved";
  else result.outcome = "unsolved";
  finish();
}

function finish() {
  writeFileSync(join(OUT, "score.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ outcome: result.outcome, editedSrc: result.editedSrc, buildExit: result.buildExit, testExit: result.testExit, summary: result.testSummary }, null, 2));
}
