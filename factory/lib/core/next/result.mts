// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// Reading an agent's RESULT: line, and the job.mjs follow-up it allows. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { RISKS, SURFACES, TYPES } from '../config/index.mts';
import { blankRoots } from '../secrets.mts';
import { isOneOf, isPlain, lookup } from '../values.mts';
import { headPoints } from './outside-text.mts';

// ---------------------------------------------------------------- reading an agent's RESULT: line

const RESULT_KEYS = ['decision', 'type', 'risk', 'pain', 'surfaces', 'reason', 'tickets', 'result', 'summary', 'verdict'];
/** Control characters a RESULT: line may not hold: LINE_BREAKERS without the tab, which separates tokens. */
const RESULT_CONTROL = new RegExp(LINE_BREAKERS.source);
const FREE_TEXT_START = /(?:^|[ \t])(reason|summary)="/;
const NOT_ONE_WORD = /[\s"]/;

/** A RESULT: line as parseResultLine reads it: its status word (or null) and its fields, or why it cannot be used. */
export type ParsedResult =
  | { ok: true; status: string | null; fields: Record<string, string> }
  | { ok: false; problem: string };

/**
 * Reads the RESULT: line an agent ends its final message with: only the last non-blank line counts, so text an agent
 * quoted earlier cannot steer a command. Gives `{ ok: true, status, fields }` or `{ ok: false, problem }`. Never throws.
 */
export function parseResultLine(text: unknown): ParsedResult {
  const no = (problem: string): ParsedResult => ({ ok: false, problem });
  const lines = typeof text === 'string' ? text.split(/\r?\n/) : [];
  let line = lines.findLast((l) => l.trim() !== '')?.trim();
  if (line === undefined) return no('no final message');
  if (line.length >= 2 && line.startsWith('`') && line.endsWith('`')) line = line.slice(1, -1);
  const head = /^RESULT:[ \t]+/.exec(line);
  if (!head) return no('the last line is not a RESULT: line');
  if (RESULT_CONTROL.test(line.replaceAll('\t', ' '))) return no('the RESULT: line holds a control character');
  let body = line.slice(head[0].length);
  const pairs: [key: string, value: string, isFree: boolean][] = [];
  const free = FREE_TEXT_START.exec(body);
  if (free) {
    const key = free[1] ?? '';
    const start = free.index + free[0].length;
    const close = body.lastIndexOf('"');
    if (close < start) return no(`${key} has no closing quote`);
    if (close !== body.length - 1) return no(`text follows the closing quote of ${key}`);
    const value = body.slice(start, close);
    if (!value) return no(`${key} is empty`);
    body = body.slice(0, free.index);
    pairs.push([key, headPoints(value, 500), true]);
  }
  const tokens = body.split(/[ \t]+/).filter(Boolean);
  const words = tokens.filter((t) => !t.includes('='));
  if (words.length > 1) return no('more than one status word');
  pairs.unshift(...tokens.filter((t) => t.includes('=')).map((t): [string, string, boolean] => [t.slice(0, t.indexOf('=')), t.slice(t.indexOf('=') + 1), false]));
  const unknown = pairs.find(([k]) => !RESULT_KEYS.includes(k));
  if (unknown) return no(`unknown field ${unknown[0]}`);
  // Every key is one of RESULT_KEYS here, so a plain assignment cannot reach the prototype.
  const fields: Record<string, string> = {};
  for (const [k, v] of pairs) {
    if (Object.hasOwn(fields, k)) return no(`${k} is given twice`);
    fields[k] = v;
  }
  const empty = pairs.find(([, v]) => v === '');
  if (empty) return no(`${empty[0]} has no value`);
  const spaced = pairs.find(([, v, isFree]) => !isFree && NOT_ONE_WORD.test(v));
  if (spaced) return no(`${spaced[0]} is not one word`);
  return { ok: true, status: words[0] ?? null, fields };
}

/** How a RESULT: field is checked: a list of allowed values, a list of surfaces, a whole number, or free text. */
export type FieldRule = readonly string[] | 'surfaces' | 'count' | 'text';

/** What one follow-up accepts: a status word alone, or fields (in flag order), the ones required, and those a decision adds. */
export type ResultShape =
  | { status: string; fields?: undefined }
  | { status?: undefined; fields: Readonly<Record<string, FieldRule>>; required: readonly string[]; requiredFor?: Readonly<Record<string, readonly string[]>> };

/**
 * What each follow-up accepts from a RESULT: line: a status word, or fields in the order they become flags, each a list
 * of allowed values, `surfaces`, `count` or `text`. `required` must be present; `requiredFor` adds fields for a decision.
 */
export const RESULT_SHAPES: Readonly<Record<string, ResultShape>> = Object.freeze({
  intake: { fields: { decision: ['accept', 'reject', 'needs-info', 'split'], risk: RISKS, type: TYPES, pain: ['low', 'high'], surfaces: 'surfaces', reason: 'text' }, required: ['decision'], requiredFor: { accept: ['risk', 'type'] } },
  decompose: { fields: { tickets: 'count' }, required: ['tickets'] },
  design: { status: 'designed' },
  spec: { status: 'spec-written' },
  grill: { fields: { result: ['clear', 'revise', 'ask'], summary: 'text' }, required: ['result', 'summary'] },
  acceptance: { status: 'tests-written' },
  build: { status: 'built' },
  review: { fields: { verdict: ['pass', 'fail'], summary: 'text' }, required: ['verdict', 'summary'] },
  approve: { fields: { decision: ['merge', 'escalate'], reason: 'text' }, required: ['decision', 'reason'] },
});

const fieldProblem = (rule: FieldRule, value: string): string | null => {
  if (typeof rule !== 'string') return rule.includes(value) ? null : `must be one of ${rule.join(', ')}`;
  if (rule === 'surfaces') return value.split(',').every((s) => isOneOf(SURFACES, s)) ? null : `must be a comma-separated list of ${SURFACES.join(', ')}`;
  if (rule === 'count') return /^[0-9]+$/.test(value) ? null : 'must be a whole number';
  return null;
};

/** The follow-up of a parsed result: the job.mjs argv, the reason of `RESULT: blocked`, or why neither can be given. */
export type FollowUpResult = { argv: string[] } | { blocked: string } | { problem: string };

/**
 * The follow-up job.mjs argv for a task's parsed result: `{ argv }`, `{ blocked: reason }` for `RESULT: blocked`, or
 * `{ problem }`. Every flag is one `--name=value` element; free text has each of `roots` blanked. Never throws.
 */
export function followUpArgs(task: unknown, parsed: unknown, roots: unknown): FollowUpResult {
  const f = isPlain(task) ? task.followUp : null;
  const shape = isPlain(f) ? lookup(RESULT_SHAPES, f.result) : undefined;
  if (!isPlain(f) || typeof f.command !== 'string' || !Array.isArray(f.args) || !f.args.every((a: unknown): a is string => typeof a === 'string') || typeof f.result !== 'string' || shape === undefined) return { problem: 'no task' };
  if (!isPlain(parsed) || parsed.ok !== true || !isPlain(parsed.fields)) return { problem: isPlain(parsed) && typeof parsed.problem === 'string' ? parsed.problem : 'no result' };
  const { status, fields } = parsed;
  const text = (v: string): string => blankRoots(v, roots);
  if (status === 'blocked') return typeof fields.reason === 'string' ? { blocked: text(fields.reason) } : { problem: 'blocked needs a reason' };
  const name = f.result;
  const keys = Object.keys(fields);
  if (shape.status !== undefined) {
    if (status !== shape.status) return { problem: `${name}: expected RESULT: ${shape.status}` };
    if (keys.length) return { problem: `${name}: ${keys[0]} is not a field of this RESULT` };
    return { argv: [f.command, ...f.args] };
  }
  if (status !== null) return { problem: `${name}: ${status} is not a field of this RESULT` };
  const stray = keys.find((k) => !Object.hasOwn(shape.fields, k));
  if (stray) return { problem: `${name}: ${stray} is not a field of this RESULT` };
  const decision = fields.decision;
  const forDecision = (shape.requiredFor && lookup(shape.requiredFor, decision)) ?? [];
  const flags: string[] = [];
  const verdict: string[] = [];
  for (const [key, rule] of Object.entries(shape.fields)) {
    if (!Object.hasOwn(fields, key)) {
      if (shape.required.includes(key)) return { problem: `${name}: ${key} is required` };
      if (forDecision.includes(key)) return { problem: `${name}: ${key} is required for ${decision}` };
      continue;
    }
    const value = fields[key];
    // parseResultLine gives only text values; a hand-made result may not.
    if (typeof value !== 'string') return { problem: `${name}: ${key} is not text` };
    const wrong = fieldProblem(rule, value);
    if (wrong) return { problem: `${name}: ${key} ${wrong}` };
    // The ticket count is only checked (split reads tickets.json), and a verdict is an argument, not a flag.
    if (name === 'review' && key === 'verdict') { verdict.push(value); continue; }
    if (rule === 'count') continue;
    flags.push(`--${key}=${rule === 'text' ? text(value) : value}`);
  }
  return { argv: [f.command, ...f.args, ...verdict, ...flags] };
}
