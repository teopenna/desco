// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';
import { RUN_HEADING, fenced, sectionLines, spanRanges } from '../markdown.mts';
import type { SpanRange } from '../markdown.mts';

// ---------------------------------------------------------------- run claims (#243)

/** The first words of a command a gate could run. A code span that starts with one, after a run verb, is a run claim. */
export const RUNNER_WORDS = Object.freeze([
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'python', 'python3', 'pytest', 'go', 'cargo', 'make', 'bash', 'sh',
  'dotnet', 'mvn', 'gradle', 'jest', 'vitest',
]);

/** What in a claim's own unit shows that the run happened: an exit code, test counts, n of m, or quoted output. */
export const RUN_EVIDENCE = Object.freeze([
  /\bexit(?:ed)?(?: with)?(?: code| status)?:? ?-?\d+\b/i,
  /\b\d+ (?:tests?|passed|passing|pass|failed|failing|fail|run|ran|ok)\b/i,
  /\b(?:tests?|pass|passed|fail|failed|ok)(?:[:=] ?| )\d+\b/i,
  /\b\d+(?: of |\/)\d+\b/,
  /\b(?:printed|prints|output|outputs|reported|reports|showed|shows)\b:? ?[`"“]/i,
]);

const RUN_VERBS = new Set(['ran', 'reran', 're-ran', 'executed']);
const OUTCOME_VERBS = new Set(['passes', 'passed', 'pass', 'fails', 'failed', 'fail', 'exited', 'gave', 'printed', 'prints', 'ran']);
const TEST_NOUNS = new Set(['test', 'tests', 'suite']);
// Negators and non-assertive words: either one before a verb in its sentence means the verb claims no run.
const UNASSERTED = new Set(['not', 'never', 'no', 'cannot', 'if', 'unless', 'whether', 'should', 'must', 'will', 'would', 'could', 'can', 'may', 'might', 'shall']);
const unasserts = (w: string): boolean => UNASSERTED.has(w) || w.endsWith("n't") || w.endsWith('n’t');
const RUN_LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

const collapse = (s: string): string => s.trim().split(/\s+/).join(' ');

/** The gate's checks as gateRuns reads them. */
interface GateRuns {
  cmds: Set<string>;
  names: Set<string>;
  firsts: Set<string>;
}

/** One run claim unbackedRunClaims finds: its 1-based line and whether it claims a command or tests ran. */
export interface RunClaim {
  line: number;
  kind: 'command' | 'tests';
}

/** One token of a line read for run claims: a code span's body or a kept word, with its sentence number. */
interface RunToken {
  word?: string;
  span?: string;
  sentence: number;
}

/** A claim's unit (a paragraph, list item or table row): its claims, its lines, and whether a fenced block follows it. */
interface RunUnit {
  claims: RunClaim[];
  lines: string[];
  fence: boolean;
}

/** What the gate's checks back: their collapsed commands, the string names and each command's first word. */
function gateRuns(checks: readonly unknown[]): GateRuns {
  const cmds = new Set<string>();
  const names = new Set<string>();
  const firsts = new Set<string>();
  for (const c of checks) {
    if (!isPlain(c) || typeof c.cmd !== 'string' || !/\S/.test(c.cmd)) continue;
    const cmd = collapse(c.cmd);
    cmds.add(cmd);
    // A split always has a first piece.
    firsts.add(cmd.split(' ')[0] ?? '');
    if (typeof c.name === 'string') names.add(c.name);
  }
  return { cmds, names, firsts };
}

/** A span body's row in the command table: null (no command), 'backed' (the gate ran it) or 'unbacked'. */
function commandRow(body: string, gate: GateRuns): 'backed' | 'unbacked' | null {
  const text = collapse(body);
  if (!text) return null;
  if (gate.cmds.has(text)) return 'backed';
  const w = text.split(' ');
  // A split always has a first piece; the third is read only when there are three.
  const head = w[0] ?? '';
  const viaRunner = ['npm', 'pnpm', 'yarn'].includes(head)
    && ((w.length === 2 && w[1] === 'test' && gate.names.has('test')) || (w.length === 3 && w[1] === 'run' && gate.names.has(w[2] ?? '')));
  if (viaRunner || (head === 'node' && w[1] === 'factory/bin/checks.mjs' && gate.cmds.size > 0)) return 'backed';
  return RUNNER_WORDS.includes(head) || gate.firsts.has(head) ? 'unbacked' : null;
}

/** A line's tokens, left to right: each span `{ span }` and each kept word `{ word }`, with its sentence number. */
function runTokens(line: string, spans: readonly SpanRange[]): RunToken[] {
  const tokens: RunToken[] = [];
  let sentence = 0;
  const words = (from: number, to: number): void => {
    for (const raw of line.slice(from, to).split(/\s+/)) {
      if (!raw) continue;
      const word = raw.toLowerCase().replace(/[^a-z0-9'’-]/g, '');
      if (word) tokens.push({ word, sentence });
      if ('.!?;'.includes(raw.charAt(raw.length - 1))) sentence++;
    }
  };
  let from = 0;
  for (const s of spans) {
    words(from, s.at);
    tokens.push({ span: s.body, sentence });
    from = s.end;
  }
  words(from, line.length);
  return tokens;
}

/** The unbacked claim a line makes before its unit's evidence is read: 'command', 'tests' or null. */
function lineClaim(line: string, spans: readonly SpanRange[], gate: GateRuns): RunClaim['kind'] | null {
  const tokens = runTokens(line, spans);
  const unasserted: boolean[] = []; // whether a negator or non-assertive word sits before each token in its sentence
  let seen = false;
  tokens.forEach((t, i) => {
    if (i && t.sentence !== tokens[i - 1]?.sentence) seen = false;
    unasserted.push(seen);
    if (t.word !== undefined && unasserts(t.word)) seen = true;
  });
  // '' for a span or past either end: no verb, noun or 'was' is empty.
  const word = (i: number): string => tokens[i]?.word ?? '';
  const wasWere = (i: number): boolean => word(i) === 'was' || word(i) === 'were';
  const runVerb = (j: number): boolean => RUN_VERBS.has(word(j)) || (word(j) === 'run' && wasWere(j - 1));
  const outcomeVerb = (k: number): boolean => OUTCOME_VERBS.has(word(k)) || (wasWere(k) && word(k + 1) === 'run');
  const claims = (at: number, verb: (v: number) => boolean, from: number, to: number): boolean => {
    for (let v = Math.max(from, 0); v <= Math.min(to, tokens.length - 1); v++) {
      if (tokens[v]?.sentence === tokens[at]?.sentence && verb(v) && !unasserted[v]) return true;
    }
    return false;
  };
  let commandSpan = false;
  for (const [i, t] of tokens.entries()) {
    if (t.span === undefined) continue;
    const row = commandRow(t.span, gate);
    if (!row) continue;
    commandSpan = true;
    if (row === 'unbacked' && (claims(i, runVerb, i - 4, i - 1) || claims(i, outcomeVerb, i + 1, i + 2))) return 'command';
  }
  if (commandSpan || gate.cmds.size > 0) return null;
  for (let k = 0; k < tokens.length; k++) {
    if (TEST_NOUNS.has(word(k)) && (claims(k, runVerb, k - 4, k - 1) || claims(k, outcomeVerb, k + 1, k + 1))) return 'tests';
  }
  return null;
}

/**
 * The lines of a build note (document 'build-note', every line) or a review ('review', its first `## What I checked`
 * section) that claim a test or command ran when nothing backs the claim: not the gate's checks (`checks`, the gate
 * record's checks array; [] when the gate ran none, null when it stopped before its checks and nothing can be compared),
 * and not the claim's own unit (a paragraph, list item or table row), through RUN_EVIDENCE or a fenced block of output
 * straight after it. Returns [{ line, kind }] in line order, `line` 1-based in the whole text and `kind` 'command' or
 * 'tests', at most one per line. Headings, `RESULT:` lines, fenced and HTML-commented lines are never claims. Linear in
 * the text; never throws.
 */
export function unbackedRunClaims(arg: unknown): RunClaim[] {
  try {
    if (!isPlain(arg) || (arg.document !== 'build-note' && arg.document !== 'review')) return [];
    const review = arg.document === 'review';
    const { text, checks } = arg;
    if (typeof text !== 'string' || !Array.isArray(checks)) return [];
    const gate = gateRuns(checks);
    const all = fenced(text, !review);
    const read = review ? sectionLines(all, 'What I checked') : all;
    const top = read?.[0];
    if (!read || !top) return [];
    const first = all.indexOf(top) + 1;
    const units: RunUnit[] = [];
    let current: RunUnit | null = null; // the unit the next plain line continues
    let attach: RunUnit | null = null; // the unit a fence opening now would belong to
    let comment = false;
    const start = (): RunUnit => {
      const unit: RunUnit = { claims: [], lines: [], fence: false };
      current = attach = unit;
      units.push(unit);
      return unit;
    };
    read.forEach(({ line, inFence, opens }, i) => {
      if (inFence) {
        if (opens && attach) attach.fence = true;
        if (opens) current = attach = null;
        return;
      }
      const spans = spanRanges(line);
      let commented = comment;
      const markers = /<!--|-->/g;
      let s = 0;
      for (let m = markers.exec(line); m; m = markers.exec(line)) {
        let span = spans[s];
        while (span && span.end <= m.index) span = spans[++s];
        if (span && span.at <= m.index) { markers.lastIndex = span.end; continue; }
        comment = m[0] === '<!--';
        commented ||= comment;
      }
      if (commented || RUN_HEADING.test(line) || line.startsWith('RESULT:')) { current = attach = null; return; }
      if (/^\s*$/.test(line)) { current = null; return; }
      const row = /^[ \t]*\|/.test(line);
      const unit = row || RUN_LIST_ITEM.test(line) || !current ? start() : current;
      unit.lines.push(line);
      const kind = lineClaim(line, spans, gate);
      if (kind) unit.claims.push({ line: first + i, kind });
      if (row) current = null;
    });
    const backed = (u: RunUnit): boolean => u.fence || RUN_EVIDENCE.some((re) => re.test(u.lines.join('\n')));
    return units.flatMap((u) => (u.claims.length && !backed(u) ? u.claims : []));
  } catch {
    return [];
  }
}
