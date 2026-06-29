// Tool sets for the E0 probe arms. All file tools are sandboxed to `workdir`.
import { tool, dynamicTool, jsonSchema } from 'ai';
import { z } from 'zod';
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const pexec = promisify(execFile);

function safe(workdir, p) {
  const abs = path.resolve(workdir, p);
  if (abs !== workdir && !abs.startsWith(workdir + path.sep)) {
    throw new Error(`path escapes workdir: ${p}`);
  }
  return abs;
}

// --- Base tools (present in EVERY arm; editing capability held constant) ---
export function baseTools(workdir, log) {
  return {
    read_file: tool({
      description: 'Read a UTF-8 text file in the project. Returns the full contents with 1-based line numbers.',
      inputSchema: z.object({ path: z.string().describe('Path relative to the project root') }),
      execute: async ({ path: p }) => {
        const abs = safe(workdir, p);
        const txt = await fs.readFile(abs, 'utf8');
        log?.('read_file', { path: p });
        const numbered = txt.split('\n').map((l, i) => `${i + 1}\t${l}`).join('\n');
        return numbered.length > 60000 ? numbered.slice(0, 60000) + '\n…[truncated]' : numbered;
      },
    }),
    edit_file: tool({
      description: 'Replace occurrences of an exact string in a file. By default replaces the first occurrence; set replace_all to change every occurrence. Returns the number of replacements.',
      inputSchema: z.object({
        path: z.string().describe('Path relative to the project root'),
        old_string: z.string().describe('Exact text to replace'),
        new_string: z.string().describe('Replacement text'),
        replace_all: z.boolean().optional().describe('Replace every occurrence (default false)'),
      }),
      execute: async ({ path: p, old_string, new_string, replace_all }) => {
        const abs = safe(workdir, p);
        const txt = await fs.readFile(abs, 'utf8');
        if (!txt.includes(old_string)) { log?.('edit_file', { path: p, ok: false }); return { ok: false, error: 'old_string not found' }; }
        const count = txt.split(old_string).length - 1;
        const out = replace_all ? txt.split(old_string).join(new_string) : txt.replace(old_string, new_string);
        await fs.writeFile(abs, out);
        const n = replace_all ? count : 1;
        log?.('edit_file', { path: p, ok: true, replacements: n });
        return { ok: true, replacements: n };
      },
    }),
    grep: tool({
      description: 'Search the project for a regular expression using ripgrep. Returns matching file:line:text (capped).',
      inputSchema: z.object({
        pattern: z.string().describe('Regular expression'),
        path: z.string().optional().describe('Optional subdir/file to limit the search'),
      }),
      execute: async ({ pattern, path: p }) => {
        const target = p ? safe(workdir, p) : workdir;
        try {
          const { stdout } = await pexec('rg', ['--line-number', '--no-heading', '--color=never', '-e', pattern, target], { cwd: workdir, maxBuffer: 8 * 1024 * 1024 });
          log?.('grep', { pattern });
          const lines = stdout.split('\n').filter(Boolean).map(l => l.replace(workdir + path.sep, ''));
          return lines.slice(0, 200).join('\n') + (lines.length > 200 ? `\n…[${lines.length - 200} more]` : '') || '(no matches)';
        } catch (e) {
          log?.('grep', { pattern, matches: 0 });
          return '(no matches)';
        }
      },
    }),
    list_dir: tool({
      description: 'List the entries (files and subdirectories) of a directory in the project.',
      inputSchema: z.object({ path: z.string().optional().describe('Directory relative to the project root (default root)') }),
      execute: async ({ path: p }) => {
        const abs = p ? safe(workdir, p) : workdir;
        const ents = await fs.readdir(abs, { withFileTypes: true });
        log?.('list_dir', { path: p || '.' });
        return ents.filter(e => e.name !== 'node_modules' && e.name !== '.git')
          .map(e => (e.isDirectory() ? e.name + '/' : e.name)).sort().join('\n');
      },
    }),
    bash: tool({
      description: 'Run a shell command from the project root. Use it to run the test suite, build, search the code, or any shell operation. Returns combined stdout+stderr (and the exit code when non-zero).',
      inputSchema: z.object({ command: z.string().describe('The shell command to run (bash -c)') }),
      execute: async ({ command }) => {
        log?.('bash', { command: command.slice(0, 300) });
        try {
          const { stdout, stderr } = await pexec('bash', ['-c', command], { cwd: workdir, timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
          const out = (stdout + (stderr ? '\n[stderr]\n' + stderr : '')).trim();
          return out.length > 30000 ? out.slice(0, 30000) + '\n…[truncated]' : (out || '(no output)');
        } catch (e) {
          const out = ((e.stdout || '') + (e.stderr ? '\n[stderr]\n' + e.stderr : '')).trim();
          const tag = e.killed ? 'timed out' : `exit ${e.code}`;
          return `[${tag}]\n` + (out.length > 30000 ? out.slice(0, 30000) + '\n…[truncated]' : out || '(no output)');
        }
      },
    }),
  };
}

// --- Navmap tools (navmap arm): pointer-first reading (Phase B idea #2).
// Replaces whole-file read_file with a WINDOWED `view`: the model is primed with a
// repo map (symbol -> file:line) and dereferences pointers to small line windows in
// throwaway space, instead of pulling whole files into durable context. The window
// is capped so a large file takes deliberate paging, not one 60K dump.
const MAX_VIEW_LINES = 160;
export function navmapTools(workdir, log) {
  return {
    view: tool({
      description:
        'Read a WINDOW of a file (not the whole file). Give path plus start_line; ' +
        `returns up to ${MAX_VIEW_LINES} numbered lines from start_line. Use the repo map's ` +
        'Lnnn line numbers to jump straight to a symbol. To see more, call again with a later ' +
        'start_line. Prefer small targeted windows over reading entire files.',
      inputSchema: z.object({
        path: z.string().describe('Path relative to the project root'),
        start_line: z.number().optional().describe('1-based line to start at (default 1)'),
        end_line: z.number().optional().describe('1-based inclusive end line (default start_line+' + MAX_VIEW_LINES + ')'),
      }),
      execute: async ({ path: p, start_line, end_line }) => {
        const abs = safe(workdir, p);
        const all = (await fs.readFile(abs, 'utf8')).split('\n');
        const total = all.length;
        let s = Math.max(1, Math.floor(start_line || 1));
        let e = end_line ? Math.floor(end_line) : s + MAX_VIEW_LINES - 1;
        if (e < s) e = s;
        if (e - s + 1 > MAX_VIEW_LINES) e = s + MAX_VIEW_LINES - 1;
        e = Math.min(e, total);
        const body = all.slice(s - 1, e).map((l, i) => `${s + i}\t${l}`).join('\n');
        log?.('view', { path: p, start: s, end: e });
        const more = e < total ? `\n…[${total - e} more lines; call view again with start_line=${e + 1}]` : '';
        return `${p} (lines ${s}-${e} of ${total})\n${body}${more}`;
      },
    }),
  };
}

// --- investigate (navmap3 arm): read-offload to a sub-agent (doc idea #3).
// The main agent delegates a focused question to a sub-agent that reads the code in its
// OWN ephemeral context and returns only a concise distilled answer (~200-400 tokens).
// The main loop's durable context therefore never holds file dumps — it carries findings,
// so it can traverse many files while staying lean. `runSubAgent(question) -> Promise<string>`
// is injected by the runner (it owns the model client + sub-agent tool loop).
// NB: the sub-agent hits the same llama-swap, so its reads DO appear in /api/metrics — to
// show the main loop's lean peak you must separate main vs sub requests in telemetry (TODO).
export function readOffloadTool(log, runSubAgent) {
  return {
    investigate: tool({
      description:
        'Delegate a focused investigation to a sub-agent that reads the code in its OWN scratch ' +
        'context and returns ONLY a concise, citation-rich answer — it does NOT put file contents ' +
        'into your context. Ask one specific question (e.g. "Which functions validate curator ' +
        'operations, and in which files?"). Use this whenever answering would need reading several ' +
        'or large files; keep your own context for findings, not code dumps.',
      inputSchema: z.object({ question: z.string().describe('A specific question for the sub-agent to investigate') }),
      execute: async ({ question }) => {
        log?.('investigate', { question: question.slice(0, 200) });
        try { return await runSubAgent(question); }
        catch (e) { return `[investigate failed: ${String(e?.message || e)}]`; }
      },
    }),
  };
}

// --- map_expand (navmap2 arm): the level-2 dereference of the two-level map.
// The system prompt carries a tiny level-1 index (names per file); map_expand(file)
// returns that file's full signatures + definition lines, sliced out of the detailed
// map (repo-map.txt) at call time — no ts-morph at runtime. Pointer-first applied to
// the map itself: pay for detail only on the files you actually open.
export function mapExpandTool(fullMapPath, log) {
  let mapText = null;
  return {
    map_expand: tool({
      description:
        'Given a source file path from the repo index, return that file\'s exported symbols with ' +
        'full signatures and definition line numbers (Lnnn). Use it after finding a symbol name in ' +
        'the index, to get the line to jump to, then read with view.',
      inputSchema: z.object({ path: z.string().describe('Source file path exactly as listed in the repo index') }),
      execute: async ({ path: p }) => {
        if (mapText == null) mapText = await fs.readFile(fullMapPath, 'utf8');
        const lines = mapText.split('\n');
        const want = p.trim();
        let i = lines.findIndex((l) => l.trim() === want);
        log?.('map_expand', { path: want, found: i >= 0 });
        if (i < 0) {
          const near = lines.filter((l) => !l.startsWith(' ') && l.includes('/') && l.includes(want.split('/').pop())).slice(0, 8);
          return `no exact file "${want}" in the map.` + (near.length ? ` Did you mean:\n${near.join('\n')}` : ' Check the index for the exact path.');
        }
        const out = [lines[i]];
        for (let j = i + 1; j < lines.length && (lines[j].startsWith('  ') || lines[j] === ''); j++) {
          if (lines[j] === '' && (j + 1 >= lines.length || !lines[j + 1].startsWith('  '))) break;
          out.push(lines[j]);
        }
        return out.join('\n').trimEnd();
      },
    }),
  };
}

// --- Serena navigation tools (serena arm only): read/navigation subset, NO editing tools
// so the navigation treatment is isolated and edit capability stays constant across arms.
const SERENA_NAV = new Set([
  'find_referencing_symbols', 'find_symbol', 'find_declaration',
  'find_implementations', 'get_symbols_overview', 'search_for_pattern',
]);

export async function serenaTools(url, log) {
  const client = new Client({ name: 'e0-harness', version: '0.1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  const { tools: list } = await client.listTools();
  const out = {};
  for (const t of list) {
    if (!SERENA_NAV.has(t.name)) continue;
    out['serena_' + t.name] = dynamicTool({
      description: t.description || `Serena ${t.name}`,
      inputSchema: jsonSchema(t.inputSchema),
      execute: async (args) => {
        const r = await client.callTool({ name: t.name, arguments: args });
        log?.('serena_' + t.name, { args });
        return r.content?.map(c => c.text ?? JSON.stringify(c)).join('\n') ?? JSON.stringify(r);
      },
    });
  }
  return { tools: out, close: () => client.close(), names: Object.keys(out) };
}

// --- Placebo tools (placebo arm): inert tools matching the serena nav count + a
// comparable description-token footprint, to isolate Serena's *navigation* value
// from the mere *context-overhead* of carrying extra tool definitions.
const PLACEBO_DESCS = {
  index_lookup: 'Look up a symbol in the precomputed project index and return symbols that reference the given symbol, using the cached cross-reference graph built from the language server backend.',
  symbol_query: 'Perform a global or local search for a symbol by name across the project using the cached index, returning matching definitions and their locations.',
  declaration_of: 'Find the declaration or definition site of a symbol using the cached language-server-derived symbol graph for the project.',
  implementors_of: 'Find the symbols that implement the given interface or abstract symbol using the cached language server backend graph.',
  outline_file: 'Get an overview of the top-level symbols defined in a given file using the cached document-symbol index for the project.',
  pattern_scan: 'Perform a search for a textual pattern across the project using the precomputed content index, returning matching locations.',
};
export function placeboTools(log) {
  const out = {};
  for (const [name, description] of Object.entries(PLACEBO_DESCS)) {
    out['idx_' + name] = tool({
      description,
      inputSchema: z.object({ query: z.string().describe('Symbol name or pattern to look up in the index') }),
      execute: async ({ query }) => { log?.('idx_' + name, { query }); return { results: [], note: 'index temporarily unavailable for this query' }; },
    });
  }
  return out;
}
