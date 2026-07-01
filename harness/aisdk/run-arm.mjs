// E0 probe runner — one arm (vanilla | serena | placebo) over a workdir.
// Outputs to OUT/: outcome.txt, agent.diff, toolcalls.jsonl, usage.json, metrics.json,
//                  transcript.txt, steps.json, wall_ms.txt, base_sha.txt
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, stepCountIs } from 'ai';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { baseTools, serenaTools, placeboTools, navmapTools, mapExpandTool, readOffloadTool } from './tools.mjs';

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : def;
}
const ARM = arg('arm', 'vanilla');
const WORKDIR = arg('workdir');
const PROMPT_FILE = arg('prompt-file');
const OUT = arg('out');
const TIMEOUT = Number(arg('timeout', '1200')) * 1000;
const MAX_STEPS = Number(arg('max-steps', '40'));
const MODEL = arg('model', 'Qwen3.6-27B-Q5-MTP-TP');
const BASE_URL = arg('base-url', 'http://localhost:8033/v1');
const SERENA_URL = arg('serena-url', 'http://127.0.0.1:8765/mcp');
const SYSTEM_FILE = arg('system', '');
const MAP_FILE = arg('map-file', '');
const PRIME_FILE = arg('prime-file', '');
const METRICS_URL = arg('metrics-url', 'http://localhost:8033/api/metrics');
if (!WORKDIR || !PROMPT_FILE || !OUT) { console.error('need --workdir --prompt-file --out'); process.exit(64); }

await fs.mkdir(OUT, { recursive: true });
const prompt = await fs.readFile(PROMPT_FILE, 'utf8');
const baseSha = execFileSync('git', ['-C', WORKDIR, 'rev-parse', 'HEAD']).toString().trim();
await fs.writeFile(`${OUT}/base_sha.txt`, baseSha);

const metricsLen = async () => { try { return (await (await fetch(METRICS_URL)).json()).length; } catch { return 0; } };
const mBefore = await metricsLen();

const toolLog = [];
const log = (name, info) => toolLog.push({ t: Date.now(), tool: name, ...info });

const marvin = createOpenAICompatible({ name: 'marvin', baseURL: BASE_URL, apiKey: 'sk-local-dummy' });

// Read-offload sub-agent (navmap3): a small read-only loop with its OWN context that
// investigates one question and returns a concise distilled answer. Its file reads stay
// in ITS context, not the main loop's. Shares the same model + telemetry window.
//
// Telemetry split: the sub-agent hits the same llama-swap, so its requests land in the
// same /api/metrics stream as the main loop. Main loop and sub-agent run SERIALLY (the
// main loop awaits this tool), so we can attribute requests by recording the metrics
// index window [start,end) each sub-agent run occupies. subWindows is consumed at the
// end to tag each metric entry main|sub, so the main-loop peak is reported uncontaminated.
const subWindows = [];
async function runSubAgent(question) {
  const subStart = await metricsLen();
  const subTools = { ...baseTools(WORKDIR, log), ...navmapTools(WORKDIR, log) };
  delete subTools.edit_file; // read-only
  let res;
  try {
    res = await generateText({
      model: marvin(MODEL), temperature: 0, seed: 42,
      stopWhen: stepCountIs(8),
      tools: subTools,
      system: 'You are a code investigator. Read the code with the tools and answer the question concisely '
        + 'and precisely, citing `symbolName` in `path/to/file.ts`. Return ONLY the distilled answer — do not '
        + 'paste large code blocks. If you cannot find something, say so briefly.',
      prompt: question,
      abortSignal: ctrl.signal,
    });
  } finally {
    subWindows.push([subStart, await metricsLen()]);
  }
  return res.text || '(sub-agent returned nothing)';
}

// Forced-verification scaffold (arm "verify"): the harness MECHANICALLY drives the model
// through the loop a frontier model runs internally and Qwen skips — decompose -> draft ->
// VERIFY-against-code (mandatory, incl. exhaustiveness/negative checks) -> revise -> (repeat).
// The model cannot satisfice past the draft: phases 3-4 always run. Mirrors the opus-vs-qwen
// process study. Read-only (comprehension). Returns the final answer + a flat step log.
async function runVerifyScaffold(question, baseSystem, scaffoldTools) {
  const allSteps = [];
  const gen = async (phase, opts) => {
    const res = await generateText({ model: marvin(MODEL), temperature: 0, seed: 42, abortSignal: ctrl.signal, ...opts });
    (res.steps || []).forEach((s) => allSteps.push({ phase, text: s.text, reasoning: s.reasoningText || '',
      toolCalls: (s.toolCalls || []).map(c => ({ name: c.toolName, input: c.input })), finish: s.finishReason }));
    return res.text || '';
  };
  // Phase 1 — DECOMPOSE (no tools): force an explicit checklist, flag exhaustive parts.
  const checklist = await gen('decompose', {
    stopWhen: stepCountIs(1),
    system: 'You are about to answer a question about a TypeScript codebase. Do NOT answer it yet. First, '
      + 'decompose the question into an explicit CHECKLIST of every distinct thing a COMPLETE answer must '
      + 'contain. For any part that says "enumerate every / list all / for each / trace every", mark it '
      + '[EXHAUSTIVE] — you will later have to PROVE the list is complete, not merely plausible. Output ONLY '
      + 'a numbered checklist.',
    prompt: question,
  });
  await fs.writeFile(`${OUT}/phase1-checklist.txt`, checklist);
  // Phase 2 — INVESTIGATE + DRAFT (tools).
  let draft = await gen('draft', {
    stopWhen: stepCountIs(14), tools: scaffoldTools,
    system: baseSystem + '\n\nInvestigate with the tools, then produce a DRAFT answer addressing EVERY '
      + 'checklist item below. Cite `symbol` in `path/to/file.ts`.\n\nCHECKLIST:\n' + checklist,
    prompt: question,
  });
  await fs.writeFile(`${OUT}/phase2-draft.txt`, draft);
  // Phases 3-4 — VERIFY (forced, skeptical) + REVISE, up to 2 rounds; stop when clean.
  let final = draft;
  for (let round = 1; round <= 2; round++) {
    const report = await gen(`verify${round}`, {
      stopWhen: stepCountIs(14), tools: scaffoldTools,
      system: 'You are a SKEPTICAL verifier. Given a DRAFT answer and its CHECKLIST, verify it against the '
        + 'ACTUAL code with the tools — assume it is wrong until proven right:\n'
        + '(a) For EACH `symbol` the draft cites, grep/read to confirm it exists at that path AND does what '
        + 'the draft claims.\n'
        + '(b) For EACH [EXHAUSTIVE] item, run a SEARCH that would expose anything missing (grep every `case` '
        + 'in the switch, every `reject(` reason, every call site, every layer) and compare to the draft. '
        + 'NAME whatever the draft missed.\n'
        + '(c) Flag anything unconfirmed or wrong.\n'
        + 'Output a VERIFICATION REPORT — per checklist item: CONFIRMED | WRONG:<what> | INCOMPLETE:<missing '
        + 'symbols>. Name concrete symbols and files.',
      prompt: 'CHECKLIST:\n' + checklist + '\n\nDRAFT ANSWER:\n' + draft,
    });
    await fs.writeFile(`${OUT}/phase3-verify${round}.txt`, report);
    final = await gen(`revise${round}`, {
      stopWhen: stepCountIs(3), tools: scaffoldTools,
      system: baseSystem + '\n\nRevise the draft into a FINAL, complete, correct answer. Incorporate EVERY '
        + 'correction and every missing symbol named in the verification report. Cite `symbol` in '
        + '`path/to/file.ts`. Output ONLY the final answer.',
      prompt: 'CHECKLIST:\n' + checklist + '\n\nPREVIOUS DRAFT:\n' + draft + '\n\nVERIFICATION REPORT:\n' + report,
    });
    await fs.writeFile(`${OUT}/phase4-final${round}.txt`, final);
    draft = final;
    if (!/\b(WRONG|INCOMPLETE|missing)\b/i.test(report)) break; // verifier found nothing -> stop
  }
  return { final, steps: allSteps };
}

// Assemble tools for the arm.
const tools = { ...baseTools(WORKDIR, log) };
let serenaHandle = null;
let mapText = '';
if (ARM === 'serena') {
  serenaHandle = await serenaTools(SERENA_URL, log);
  Object.assign(tools, serenaHandle.tools);
  console.error(`[serena arm] nav tools: ${serenaHandle.names.join(', ')}`);
} else if (ARM === 'placebo') {
  Object.assign(tools, placeboTools(log));
} else if (ARM === 'navmap') {
  // Pointer-first: drop whole-file read_file in favour of windowed `view`, and
  // prime the system prompt with the repo map (built by harness/navmap/build-map.mjs).
  delete tools.read_file;
  Object.assign(tools, navmapTools(WORKDIR, log));
  if (!MAP_FILE) { console.error('navmap arm needs --map-file'); process.exit(64); }
  mapText = await fs.readFile(MAP_FILE, 'utf8');
  console.error(`[navmap arm] map ~${Math.round(mapText.length / 4)} tok; tools: ${Object.keys(tools).join(', ')}`);
} else if (ARM === 'navmap2') {
  // Two-level map: prime with the tiny level-1 names index; map_expand() dereferences a
  // file to full signatures+lines on demand; view() reads the code. Keeps the floor small.
  delete tools.read_file;
  Object.assign(tools, navmapTools(WORKDIR, log));
  if (!MAP_FILE || !PRIME_FILE) { console.error('navmap2 arm needs --map-file (full) and --prime-file (level1)'); process.exit(64); }
  Object.assign(tools, mapExpandTool(MAP_FILE, log));
  mapText = await fs.readFile(PRIME_FILE, 'utf8');
  console.error(`[navmap2 arm] prime ~${Math.round(mapText.length / 4)} tok; tools: ${Object.keys(tools).join(', ')}`);
} else if (ARM === 'navmap3') {
  // navmap2 + read-offload: the level-1 index/map_expand/view PLUS an `investigate` sub-agent
  // for bulk reading, so the main loop carries findings, not file dumps (doc idea #3). UNTESTED
  // (built while the TP GPU was down) — needs a live model run + main/sub telemetry split.
  delete tools.read_file;
  Object.assign(tools, navmapTools(WORKDIR, log));
  if (!MAP_FILE || !PRIME_FILE) { console.error('navmap3 arm needs --map-file (full) and --prime-file (level1)'); process.exit(64); }
  Object.assign(tools, mapExpandTool(MAP_FILE, log));
  Object.assign(tools, readOffloadTool(log, runSubAgent));
  mapText = await fs.readFile(PRIME_FILE, 'utf8');
  console.error(`[navmap3 arm] prime ~${Math.round(mapText.length / 4)} tok; tools: ${Object.keys(tools).join(', ')}`);
} else if (ARM === 'navmap3x') {
  // FORCED read-offload: like navmap3 but the main loop has NO direct code-body reader
  // (no view, no grep, no bash) — only the level-1 index, map_expand (signatures/pointers),
  // and investigate. The ONLY path to actual code is delegating to the sub-agent, so this
  // isolates the architecture question idea #3 really asks: with all reading offloaded, does
  // the main loop stay lean (main_peak) at held recall? (navmap3 showed the model won't CHOOSE
  // to offload when view is available; this measures the mechanism's ceiling when it must.)
  delete tools.read_file; delete tools.grep; delete tools.bash;
  if (!MAP_FILE || !PRIME_FILE) { console.error('navmap3x arm needs --map-file (full) and --prime-file (level1)'); process.exit(64); }
  Object.assign(tools, mapExpandTool(MAP_FILE, log));
  Object.assign(tools, readOffloadTool(log, runSubAgent));
  mapText = await fs.readFile(PRIME_FILE, 'utf8');
  console.error(`[navmap3x arm] prime ~${Math.round(mapText.length / 4)} tok; tools: ${Object.keys(tools).join(', ')}`);
} else if (ARM === 'navmap3h') {
  // HYBRID offload — for EDITING tasks. Forced comprehension-offload like navmap3x
  // (no grep/bash/read_file, so understanding the codebase must go through `investigate`
  // sub-agents that keep the main loop lean), BUT keeps `view` so the agent can read the
  // EXACT lines it is about to change — edit_file needs precise source text that a
  // distilled summary won't give. The design under test: can a lean main loop and correct
  // edits coexist? Delegate understanding; read directly only at the edit site.
  delete tools.read_file; delete tools.grep; delete tools.bash;
  Object.assign(tools, navmapTools(WORKDIR, log));            // view (edit-site reads)
  if (!MAP_FILE || !PRIME_FILE) { console.error('navmap3h arm needs --map-file (full) and --prime-file (level1)'); process.exit(64); }
  Object.assign(tools, mapExpandTool(MAP_FILE, log));
  Object.assign(tools, readOffloadTool(log, runSubAgent));
  mapText = await fs.readFile(PRIME_FILE, 'utf8');
  console.error(`[navmap3h arm] prime ~${Math.round(mapText.length / 4)} tok; tools: ${Object.keys(tools).join(', ')}`);
}

let system = SYSTEM_FILE
  ? await fs.readFile(SYSTEM_FILE, 'utf8')
  : [
      'You are a precise software engineer working in a TypeScript monorepo.',
      'Use the available tools to inspect the code and make the requested change.',
      'Make ONLY the requested change; touch all and only the sites that must change.',
      'When done, stop. Do not ask questions.',
    ].join(' ');
if (ARM === 'navmap' && mapText) {
  system += [
    '\n\n## How to navigate this repo',
    'Below is a REPO MAP: every source file with its exported top-level symbols and their definition line (Lnnn).',
    'Use it to jump straight to the relevant code with the `view` tool (path + start_line) instead of reading whole',
    'files or grepping blindly. The map tells you WHERE a symbol is defined; `view` shows you the code there.',
    'Read small targeted windows; do not pull entire files into context. Keep your context lean.',
    '\n' + mapText,
  ].join('\n');
} else if ((ARM === 'navmap2' || ARM === 'navmap3') && mapText) {
  system += [
    '\n\n## How to navigate this repo',
    'Below is a REPO INDEX: every source file with the NAMES of its exported symbols. Workflow:',
    '1. Find the symbol you need in the index to learn WHICH file it is in.',
    '2. Call `map_expand("<file>")` to get that file\'s full signatures and definition lines (Lnnn).',
    '3. Call `view(path, start_line)` to read the small window of code you actually need.',
    ...(ARM === 'navmap3'
      ? ['For anything needing several or large files, delegate with `investigate("<question>")` — a '
         + 'sub-agent reads in its own context and returns a concise answer, keeping your context lean.']
      : []),
    'Do not read whole files or grep blindly; navigate via the index. Keep your context lean.',
    '\n' + mapText,
  ].join('\n');
} else if (ARM === 'navmap3x' && mapText) {
  system += [
    '\n\n## How to navigate this repo',
    'Below is a REPO INDEX: every source file with the NAMES of its exported symbols. You CANNOT read',
    'code files directly — you have no file reader. To learn anything about the actual code you MUST',
    'delegate. Workflow:',
    '1. Find the relevant symbols/files in the index, and optionally `map_expand("<file>")` for signatures.',
    '2. Call `investigate("<specific question>")` — a sub-agent reads the code in its own context and',
    '   returns a concise, citation-rich answer. Ask focused questions; make as many investigate calls',
    '   as you need. Build your final answer from the sub-agent\'s findings.',
    'Keep your own context for findings, never code dumps.',
    '\n' + mapText,
  ].join('\n');
} else if (ARM === 'navmap3h' && mapText) {
  system += [
    '\n\n## How to navigate this repo',
    'Below is a REPO INDEX: every source file with the NAMES of its exported symbols. Use it to work in',
    'two modes and keep your own context lean:',
    '1. UNDERSTAND (delegate): to learn how the code works — locate a bug, trace behaviour across files —',
    '   call `investigate("<specific question>")`. A sub-agent reads in its OWN context and returns a',
    '   concise, citation-rich answer (file + `symbol` + line). Do this for all comprehension; you have no',
    '   grep and no whole-file reader, so investigate is how you explore. Make as many calls as you need.',
    '2. EDIT (read directly, narrowly): once investigate has told you the exact file + lines to change,',
    '   use `map_expand("<file>")` then `view(path, start_line)` to read ONLY those few lines, so your',
    '   `edit_file` matches the real source text. Do not view widely — view only the edit site.',
    'Carry findings, not code dumps. Delegate to understand; read directly only where you edit.',
    '\n' + mapText,
  ].join('\n');
}

const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
const start = Date.now();
let outcome = 'error', text = '', steps = [], usage = null, errMsg = null;
try {
  if (ARM === 'verify') {
    const r = await runVerifyScaffold(prompt, system, tools);
    text = r.final;
    steps = r.steps.map((s, i) => ({ i, ...s }));
    outcome = 'completed';
  } else {
  const res = await generateText({
    model: marvin(MODEL),
    temperature: 0, seed: 42,
    stopWhen: stepCountIs(MAX_STEPS),
    tools,
    system, prompt,
    abortSignal: ctrl.signal,
    onStepFinish: (s) => { if (s.text) process.stderr.write('.'); },
  });
  text = res.text; usage = res.usage;
  steps = res.steps.map((s, i) => ({ i, text: s.text, reasoning: s.reasoningText || '', toolCalls: (s.toolCalls || []).map(c => ({ name: c.toolName, input: c.input })), finish: s.finishReason }));
  outcome = 'completed';
  }
} catch (e) {
  errMsg = String(e?.message || e);
  outcome = ctrl.signal.aborted ? 'timeout' : 'error';
} finally {
  clearTimeout(timer);
  if (serenaHandle) try { await serenaHandle.close(); } catch {}
}
const wallMs = Date.now() - start;

// Capture diff + classify empty-patch.
const diff = execFileSync('git', ['-C', WORKDIR, 'diff']).toString();
await fs.writeFile(`${OUT}/agent.diff`, diff);
if (outcome === 'completed' && diff.trim() === '') outcome = 'empty-patch';

// Telemetry slice from llama-swap. Tag each entry main|sub by whether its absolute index
// falls inside a sub-agent window (navmap3 read-offload). For non-navmap3 arms subWindows
// is empty, so everything is "main" and the output is unchanged.
let metrics = [];
let metricsSplit = null;
try {
  const all = await (await fetch(METRICS_URL)).json();
  metrics = all.slice(mBefore).map((e, idx) => {
    const abs = mBefore + idx;
    const origin = subWindows.some(([a, b]) => abs >= a && abs < b) ? 'sub' : 'main';
    return { ...e, origin };
  });
  const peakOf = (es) => Math.max(0, ...es.map((e) => (e.tokens?.input_tokens || 0) + (e.tokens?.cache_tokens || 0)));
  const compOf = (es) => es.reduce((s, e) => s + (e.tokens?.input_tokens || 0), 0);
  const main = metrics.filter((e) => e.origin === 'main');
  const sub = metrics.filter((e) => e.origin === 'sub');
  metricsSplit = {
    main_peak: peakOf(main), main_compute: compOf(main), main_requests: main.length,
    sub_peak: peakOf(sub), sub_compute: compOf(sub), sub_requests: sub.length,
    total_peak: peakOf(metrics), total_compute: compOf(metrics),
  };
} catch {}

await Promise.all([
  fs.writeFile(`${OUT}/outcome.txt`, outcome),
  fs.writeFile(`${OUT}/wall_ms.txt`, String(wallMs)),
  fs.writeFile(`${OUT}/transcript.txt`, text + (errMsg ? `\n\n[error] ${errMsg}` : '')),
  fs.writeFile(`${OUT}/steps.json`, JSON.stringify(steps, null, 2)),
  fs.writeFile(`${OUT}/toolcalls.jsonl`, toolLog.map(JSON.stringify).join('\n')),
  fs.writeFile(`${OUT}/usage.json`, JSON.stringify(usage ?? {}, null, 2)),
  fs.writeFile(`${OUT}/metrics.json`, JSON.stringify(metrics)),
  fs.writeFile(`${OUT}/metrics-split.json`, JSON.stringify(metricsSplit ?? {}, null, 2)),
]);

const toolCounts = toolLog.reduce((a, t) => ((a[t.tool] = (a[t.tool] || 0) + 1), a), {});
console.error(`\narm=${ARM} outcome=${outcome} wall_ms=${wallMs} steps=${steps.length} diff_bytes=${diff.length}`);
console.error(`tool calls: ${JSON.stringify(toolCounts)}`);
if (metricsSplit && metricsSplit.sub_requests > 0)
  console.error(`telemetry: main_peak=${metricsSplit.main_peak} (compute ${metricsSplit.main_compute}, ${metricsSplit.main_requests} req) | sub_peak=${metricsSplit.sub_peak} (compute ${metricsSplit.sub_compute}, ${metricsSplit.sub_requests} req)`);
console.log(outcome);
