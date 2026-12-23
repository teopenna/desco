// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The spec-check and review loops: who reviews a round, the commit range each reviewer reads, and the stall brake.
import { LINE_BREAKERS, SHA } from './base.mts';
import { filled, isObject, isPlain } from './values.mts';

/** A round's recorded panel, as job.json holds it under `panels`. */
export interface RoundPanel {
  reviewers?: readonly string[];
  [field: string]: unknown;
}

/** What roundReviewers reads of a job: its round, its planned reviewers and the panels recorded per round. */
export interface PanelJob<R extends { name: string }> {
  round?: number;
  reviewers: R[];
  panels?: Readonly<Record<string, RoundPanel | undefined>>;
}

/** Why a loop stalls, as decideLoopStall names it. */
export type StallRule = 'repeated' | 'unchanged' | 'reworded' | 'same-failure';

/** The reviewers for one round: the round's recorded panel, or the job's full planned panel when none was recorded. */
export function roundReviewers<R extends { name: string }>(job: PanelJob<R>, round: number | undefined = job.round): R[] {
  // A key as a property lookup makes it: a missing round reads the key "undefined", as it always has.
  const panel = job.panels?.[String(round)];
  if (!panel) return job.reviewers;
  const kept = job.reviewers.filter((r) => (panel.reviewers || []).includes(r.name));
  return kept.length ? kept : job.reviewers;
}

/** The commit range `from..to` a reviewer reads from a recorded ranges map, or null for the whole diff. */
export function reviewRange(ranges: unknown, name: unknown): string | null {
  if (typeof name !== 'string' || !isObject(ranges) || !Object.hasOwn(ranges, name)) return null;
  const r = ranges[name];
  const sha = (x: unknown): x is string => typeof x === 'string' && SHA.test(x);
  return isObject(r) && r.rule === 'delta' && sha(r.from) && sha(r.to) && r.from !== r.to ? `${r.from}..${r.to}` : null;
}

/*
 * The stall brake for the spec-check and review loops. A LoopRecord is one failed round, with no prose in it:
 * { round, checked (16-hex spec hash or reviewed commit; null = unknown),
 *   substance? (spec loop only: 16-hex specSubstance of the spec checked; null when it cannot be read; absent on review
 *   records and on records written before #246), failure (16-hex probe hash; '' = none),
 *   repeated (code-made labels: the ids of earlier spec check items marked not closed in the `## Earlier gaps` table,
 *   or the review findings a reviewer marked `Repeats: yes`), failed? (review loop: reviewers) }.
 */

/**
 * Does `current` repeat the last record in `previous`? `repeated`: an earlier spec check item is not closed, or a
 * reviewer marked a finding as not fixed;
 * `unchanged`: the same spec or commit was checked again;
 * `reworded`: a different spec with the same substance (specSubstance) and the same Boundary-probe result (failure), so
 * only its wording changed; `same-failure`: the same exact probe failure.
 * No last record never stalls. Pure; never throws.
 */
export function decideLoopStall(previous: unknown, current: unknown): { stall: boolean; rules: StallRule[] } {
  const last: unknown = Array.isArray(previous) ? previous.at(-1) : undefined;
  if (!isPlain(last) || !isPlain(current)) return { stall: false, rules: [] };
  const rules: StallRule[] = [];
  if (Array.isArray(current.repeated) && current.repeated.some(filled)) rules.push('repeated');
  if (filled(current.checked) && current.checked === last.checked) rules.push('unchanged');
  const reworded = filled(current.substance) && current.substance === last.substance
    && filled(current.checked) && filled(last.checked) && current.checked !== last.checked
    && typeof current.failure === 'string' && current.failure === last.failure;
  if (reworded) rules.push('reworded');
  if (filled(current.failure) && current.failure === last.failure) rules.push('same-failure');
  return { stall: rules.length > 0, rules };
}

/** `a`, `a and b`, `a, b and c`; past five, the first five and `and <k> more`. */
function labelList(labels: readonly string[]): string {
  if (labels.length > 5) return `${labels.slice(0, 5).join(', ')} and ${labels.length - 5} more`;
  return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels.join('');
}

/**
 * The block reason for a spec (`loop` 'spec') or review stall. It is posted on the public issue, so it holds only round
 * numbers, rule clauses, code-made labels, a short commit and plain file names; never agent text or a path. Never throws.
 */
export function renderLoopStall(loop: unknown, current: unknown, last: unknown, rules: unknown, files: unknown): string {
  const review = loop === 'review';
  const round = (r: unknown): number | '?' => {
    const n = isObject(r) ? r.round : undefined;
    return typeof n === 'number' && Number.isSafeInteger(n) ? n : '?';
  };
  const [c, l] = [round(current), round(last)];
  const repeated = isObject(current) ? current.repeated : undefined;
  const labels = (Array.isArray(repeated) ? repeated : []).filter(filled).map((s) => s.replace(LINE_BREAKERS, ' '));
  const checked = isObject(current) ? current.checked : undefined;
  const commit = typeof checked === 'string' && /^[0-9a-f]{7,64}$/i.test(checked) ? checked.slice(0, 7) : 'unknown';
  const clauses: Record<string, string> = {
    repeated: labels.length ? `${labelList(labels)} ${labels.length > 1 ? 'are' : 'is'} ${review ? 'marked as not fixed' : 'not closed'}` : '',
    unchanged: review ? `the reviewers saw the same commit (${commit}) as in round ${l}` : `spec.md did not change since round ${l}`,
    reworded: review ? '' : `spec.md changed only in wording since round ${l}`,
    'same-failure': `the Boundary probes fail the same way as in round ${l}`,
  };
  // A rule is looked up as a property key, so String(r) is the key Object.hasOwn would use.
  const said = (Array.isArray(rules) ? rules : []).map((r: unknown) => String(r)).filter((r) => Object.hasOwn(clauses, r)).map((r) => clauses[r]).filter((s): s is string => Boolean(s));
  const names = (Array.isArray(files) ? files : []).filter((f: unknown): f is string => typeof f === 'string' && /^[A-Za-z0-9._-]+$/.test(f));
  const lead = review
    ? `Review round ${c} failed the same way as round ${l}, so the rework is not converging: `
    : `The spec check in round ${c} found the same problems as round ${l}, so the spec is not converging: `;
  return `${lead}${said.join('; ')}.${names.length ? ` See ${names.join(', ')}.` : ''}`;
}
