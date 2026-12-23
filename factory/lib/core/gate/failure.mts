// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { sha256 } from '../base.mts';
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isObject, isOneOf, isPlain } from '../values.mts';
import { blankRoots } from '../secrets.mts';
import { summarizeTestOutput } from '../test-output.mts';
import { isBlocking } from './findings.mts';
import { REGRESSION_FAILURES } from './regression-verdict.mts';
import type { Config } from '../config-types.mts';

/** 12 hex of a check's output with the noise that differs between identical runs removed: paths, positions, timings, ids, order. */
function outputFingerprint(out: string, roots: unknown): string {
  let t = out.replace(/\r\n/g, '\n').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  t = blankRoots(t, roots);
  t = t.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<t>');
  t = t.replace(/(\.[A-Za-z0-9]+):\d+(?::\d+)?/g, '$1').replace(/^(\s*)\d+:\d+(?=\s|$)/gm, '$1').replace(/\(\d+,\s?\d+\)/g, '').replace(/\bline \d+/gi, 'line');
  t = t.replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\b/g, '<t>').replace(/\bduration_ms\s+\d+(?:\.\d+)?/g, 'duration_ms <t>')
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|seconds?|sec|min|s|m)\b/g, '<t>');
  t = t.replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi, '<hex>');
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean).sort();
  return sha256(lines.join('\n')).slice(0, 12);
}

const testName = (name: unknown): string => String(name).replace(/\s*\(\d+(?:\.\d+)?\s?(?:ms|s)\)$/, '').replace(/\s+/g, ' ').trim();

function checkPart(c: Record<string, unknown>, roots: unknown): string {
  const head = `check ${c.set} \`${c.cmd}\` exit ${Number.isInteger(c.code) ? c.code : '?'}`;
  const out = typeof c.out === 'string' ? c.out : '';
  const failing = summarizeTestOutput(out)?.failing;
  if (Array.isArray(failing) && failing.length) return `${head}: tests ${failing.map(testName).sort().join(' | ')}`;
  return `${head}: output ${outputFingerprint(out, roots)}`;
}

/** What made a gate fail: its readable parts, sorted, and a 16-hex signature of them ('' when there are none). */
export interface FailureSignature {
  signature: string;
  parts: string[];
}

/**
 * What made a gate fail, as readable `parts` (sorted, duplicates kept) and a 16-hex `signature` of them ('' when there
 * are none). Run-to-run noise (timings, positions, roots, ids, order) is left out, so two identical failures match.
 * Never throws: a missing or malformed fact contributes no part.
 */
export function failureSignature(facts: unknown): FailureSignature {
  try {
    const f = isObject(facts) ? facts : {};
    const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const raw: string[] = [];
    for (const line of strings(f.dirty)) if (line.trim()) raw.push(`dirty: ${line}`);
    if (f.noCommits === true) raw.push('no-commits');
    if (isObject(f.conflict)) {
      const files = strings(f.conflict.files);
      if (files.length) for (const file of files) raw.push(`conflict ${f.conflict.base}: ${file}`);
      else raw.push(`conflict ${f.conflict.base}`);
    }
    for (const p of strings(f.prProblems)) raw.push(`pr: ${p}`);
    for (const e of objects(f.evidence)) raw.push(`evidence ${e.rule}: ${e.message}`);
    for (const x of objects(f.findings)) if (isBlocking(x)) raw.push(`scan ${x.set} ${x.rule}${x.file ? ` ${x.file}` : ''}`);
    if (typeof f.jobConfigError === 'string' && f.jobConfigError) raw.push(`job-config: ${f.jobConfigError}`);
    for (const c of objects(f.checks)) if (c.pass !== true && typeof c.cmd === 'string') raw.push(checkPart(c, f.roots));
    for (const sha of strings(f.attribution)) raw.push(`attribution ${sha}`);
    if (isPlain(f.regression) && isOneOf(REGRESSION_FAILURES, f.regression.rule)) {
      const files = strings(f.regression.files);
      raw.push(`regression ${f.regression.rule}${files.length ? `: ${files.join(' ')}` : ''}`);
    }
    const parts = raw.map((p) => blankRoots(p, f.roots)).sort();
    return { signature: parts.length ? sha256(parts.join('\n')).slice(0, 16) : '', parts };
  } catch {
    return { signature: '', parts: [] };
  }
}

/** After a failed gate: who goes next, and by which rule. */
export type GateFailureDecision = { next: 'human'; rule: 'stall' | 'cap' } | { next: 'build'; rule: 'retry' };

/**
 * After a failed gate: a human when it failed the same way as the one before (`stall`, checked first) or when the
 * `maxGateFailures` brake is passed (`cap`); otherwise back to the builder. `failures` counts this failure.
 */
export function decideGateFailure({ failures, previous, signature }: { failures: number; previous?: unknown; signature?: unknown }, cfg: Config = DEFAULT_CONFIG): GateFailureDecision {
  const last: unknown = Array.isArray(previous) ? previous.at(-1) : undefined;
  if (typeof signature === 'string' && signature && last === signature) return { next: 'human', rule: 'stall' };
  if (failures > cfg.maxGateFailures) return { next: 'human', rule: 'cap' };
  return { next: 'build', rule: 'retry' };
}

/** The block reason for a stall: the first three parts of the failure, each shaped to one short line. */
export function renderStall(parts: unknown, file: unknown): string {
  const list: readonly unknown[] = Array.isArray(parts) ? parts : [];
  const shape = (p: unknown): string => {
    const s = String(p).replace(/^(check \S+ `.*` exit \S+): output [0-9a-f]{12}$/, '$1, same output').replace(/\s+/g, ' ');
    return s.length > 200 ? `${s.slice(0, 199)}…` : s;
  };
  const more = list.length > 3 ? `; and ${list.length - 3} more` : '';
  return `The gate failed the same way twice in a row, so the build is not converging: ${list.slice(0, 3).map(shape).join('; ')}${more}. See ${file}.`;
}
