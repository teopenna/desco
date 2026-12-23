// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// What fills an agent's context: the keys of a run's tool results and the report across jobs.
// Callers import from core.mts, not from here.
import { isCount, isObject, isPlain, own } from '../values.mts';
import { isSafeInt, listOf } from './shared.mts';
import type { ContextTop, TranscriptContext } from './usage.mts';

// ---------------------------------------------------------------- what fills an agent's context (#472)

/** How many keys one run's context record keeps, and how many the report shows per stage. */
export const CONTEXT_TOP = 12;
const CONTEXT_KEY = /^[A-Za-z0-9._/:()@+ -]{1,160}$/;

// A path with forward slashes, for matching.
const slashed = (p: unknown): string => String(p).replaceAll('\\', '/');

// A shell command's kind: the first word after any leading `cd <dir> &&`, with git's subcommand, node's script file
// name or flag, and npm's script.
function shellKind(command: unknown): string {
  let cmd = String(command).trim();
  for (let i = 0; i < 4; i++) {
    const m = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/.exec(cmd);
    if (!m) break;
    cmd = cmd.slice(m[0].length);
  }
  const words = cmd.split(/\s+/).filter(Boolean);
  const [head = '', second, third] = words;
  const first = head.split('/').pop();
  if (!first) return 'shell';
  if (first === 'git' && second) return `shell:git ${second}`;
  if (first === 'npm' && second) return `shell:npm ${second === 'run' && third ? `run ${third}` : second}`;
  if (first === 'node' && second) return `shell:node ${second.startsWith('-') ? second : slashed(second).split('/').pop()}`;
  return `shell:${first}`;
}

/**
 * The kind of one tool call, for the context report: what it read or ran, never what came back.
 * Requires: name is the tool's name and input its input; roots the absolute folders of the checkout. Anything is read
 * safely.
 * Ensures: returns a short key. A file in a job folder is `job:<file name>` with round numbers as N (`job:gate-N.md`);
 * a file in a job's worktree or under a root is `repo:<path inside it>`; any other path is `outside`. A read of part
 * of a file adds ` (part)`. A shell command is `shell:<first word>` (`shell:git diff`, `shell:node job.mjs`,
 * `shell:npm test`); a grep or glob is `search`; any other tool `tool:<name>`. A key that is not of a safe shape
 * becomes `other`, so no text of a command or path beyond its kind reaches job state.
 */
export function contextKey(name: unknown, input: unknown, roots: unknown = []): string {
  try {
    const args = isPlain(input) ? input : {};
    let key: string;
    if (name === 'Read' || name === 'NotebookRead') {
      const p = slashed(args.file_path ?? args.notebook_path ?? '');
      const job = /\/factory\/jobs\/[^/]+\/([^/]+)$/.exec(p)?.[1];
      const tree = /\/\.factory\/worktrees\/[^/]+\/(.+)$/.exec(p)?.[1];
      const root = listOf(roots).map((r) => slashed(r).replace(/\/$/, '')).find((r) => r && p.toLowerCase().startsWith(`${r.toLowerCase()}/`));
      if (job !== undefined) key = `job:${job.replace(/-\d+(?=[-.])/g, '-N')}`;
      else if (tree !== undefined) key = `repo:${tree}`;
      else if (root) key = `repo:${p.slice(root.length + 1)}`;
      else key = 'outside';
      if (args.offset !== undefined || args.limit !== undefined || args.pages !== undefined) key += ' (part)';
    } else if (name === 'Bash' || name === 'PowerShell') key = shellKind(args.command ?? '');
    else if (name === 'Grep' || name === 'Glob') key = 'search';
    else key = `tool:${String(name)}`;
    return CONTEXT_KEY.test(key) ? key : 'other';
  } catch {
    return 'other';
  }
}

// The size of one tool result as the model reads it: its text, and an image's encoded data.
function resultSize(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const b of listOf(content)) {
    if (!isObject(b)) continue;
    const source = b.source;
    if (typeof b.text === 'string') n += b.text.length;
    else if (isObject(source) && typeof source.data === 'string') n += source.data.length;
  }
  return n;
}

/**
 * What filled the context of one slice of a transcript: the characters of each tool result, by the kind of call that
 * asked for it (contextKey). Only results of tool calls made in the slice's messages count.
 * Requires: lines the transcript's lines; ids the message ids of the slice (a Set or a list); roots as contextKey.
 * Ensures: returns `{ toolChars, calls, top }`: the characters of every counted result, how many calls, and the
 * CONTEXT_TOP largest kinds as `[{ key, chars, calls }]`, largest first, ties by key. Never throws.
 */
export function transcriptContext(lines: unknown, ids: unknown, roots: unknown = []): TranscriptContext {
  const want: ReadonlySet<unknown> = ids instanceof Set ? ids : new Set(listOf(ids));
  const uses = new Map<unknown, string>();
  const totals = new Map<string, ContextTop>();
  let toolChars = 0;
  let calls = 0;
  for (const line of listOf(lines)) {
    if (typeof line !== 'string' || !line.trim()) continue;
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    const message = isObject(entry) ? entry.message : undefined;
    const content = isObject(message) ? message.content : undefined;
    if (!isObject(entry) || !isObject(message) || !Array.isArray(content)) continue;
    if (entry.type === 'assistant' && want.has(message.id)) {
      for (const b of listOf(content)) if (isObject(b) && b.type === 'tool_use' && typeof b.id === 'string') uses.set(b.id, contextKey(b.name, b.input, roots));
    } else if (entry.type === 'user') {
      for (const b of listOf(content)) {
        if (!isObject(b) || b.type !== 'tool_result') continue;
        const key = uses.get(b.tool_use_id);
        if (key === undefined) continue;
        uses.delete(b.tool_use_id);
        const chars = resultSize(b.content);
        const t = totals.get(key) ?? { key, chars: 0, calls: 0 };
        t.chars += chars;
        t.calls += 1;
        totals.set(key, t);
        toolChars += chars;
        calls += 1;
      }
    }
  }
  const top = [...totals.values()].sort((a, b) => b.chars - a.chars || (a.key < b.key ? -1 : 1)).slice(0, CONTEXT_TOP);
  return { toolChars, calls, top };
}

/** One kind of call in the context report, with its share of the stage's characters. */
export interface ContextShare extends ContextTop {
  share: number;
}

/** One stage of the context report. */
export interface ContextStage {
  runs: number;
  toolChars: number;
  top: ContextShare[];
}

/** contextReport's answer. */
export interface ContextReport {
  runs: number;
  toolChars: number;
  byStage: Record<string, ContextStage>;
}

/**
 * The context report across jobs: for each stage, what its agents' tool calls read into context.
 * Requires: jobs as listJobs gives them; each usage record may carry `context` (transcriptContext's, on the first
 * record of a run).
 * Ensures: returns `{ runs, toolChars, byStage }`: the runs measured, their tool-result characters, and per stage
 * `{ runs, toolChars, top: [{ key, chars, calls, share }] }`, share of the stage's characters to three places, the
 * CONTEXT_TOP largest kinds. A record whose context is not of that shape is left out. Never throws.
 */
export function contextReport(jobs: unknown): ContextReport {
  const byStage: Record<string, { runs: number; toolChars: number; keys: Map<string, ContextTop> }> = {};
  let runs = 0;
  let toolChars = 0;
  for (const job of listOf(jobs)) {
    for (const r of listOf(isObject(job) ? job.usage : undefined)) {
      if (!isObject(r)) continue;
      const c = r.context;
      if (!isPlain(c) || !isCount(c.toolChars) || !Array.isArray(c.top) || typeof r.stage !== 'string') continue;
      const s = own(byStage, r.stage, () => ({ runs: 0, toolChars: 0, keys: new Map<string, ContextTop>() }));
      s.runs += 1;
      s.toolChars += c.toolChars;
      runs += 1;
      toolChars += c.toolChars;
      for (const t of listOf(c.top)) {
        if (!isPlain(t) || typeof t.key !== 'string' || !CONTEXT_KEY.test(t.key) || !isSafeInt(t.chars) || !isSafeInt(t.calls)) continue;
        const k = s.keys.get(t.key) ?? { key: t.key, chars: 0, calls: 0 };
        k.chars += t.chars;
        k.calls += t.calls;
        s.keys.set(t.key, k);
      }
    }
  }
  const out: Record<string, ContextStage> = {};
  for (const stage of Object.keys(byStage).sort()) {
    const s = Object.hasOwn(byStage, stage) ? byStage[stage] : undefined;
    if (s === undefined) continue;
    const top = [...s.keys.values()].sort((a, b) => b.chars - a.chars || (a.key < b.key ? -1 : 1)).slice(0, CONTEXT_TOP)
      .map((k) => ({ ...k, share: s.toolChars ? Math.round((1000 * k.chars) / s.toolChars) / 1000 : 0 }));
    own(out, stage, () => ({ runs: s.runs, toolChars: s.toolChars, top }));
  }
  return { runs, toolChars, byStage: out };
}
