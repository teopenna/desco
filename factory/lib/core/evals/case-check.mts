// Part of factory/lib/core.mts: the evals area (#576), whose public names evals/index.mts lists. Checking an eval case folder: its files, its case.json fields and its expected findings.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { scanSecrets } from '../secrets.mts';
import { personalData } from '../context/index.mts';
import { byCodeUnit, countable, isOneOf, isPlain } from '../values.mts';
import { citationPath } from '../citations.mts';
import { EVAL_ID, EVAL_INPUTS } from './case-format.mts';
import { evalText, scoreEvalAttempt } from './scoring.mts';
import { listOf } from './shared.mts';
import type { EvalLevel } from './case-format.mts';

/** One problem evalCaseProblems finds in an eval case folder. */
export interface EvalCaseProblem {
  rule: string;
  message: string;
}

// Words every finding of the output templates holds: the eight GRILL_LABEL words and the REVIEW_CONTRACT.md finding words.
const EVAL_TEMPLATE_WORDS = ['gap', 'answer', 'recommended', 'evidence', 'needs a human', 'repeats', 'why it matters', 'options', 'where', 'fix', 'blocker', 'major', 'minor'];

const EVAL_FROM_PROBLEM = 'from must hold issue and round as whole numbers from 1, at as an ISO time such as 2026-12-10T14:36:44.751Z, and a note of 1 to 300 characters';
const EVAL_FIELDS = ['format', 'id', 'stage', 'agent', 'reviewer', 'kind', 'from', 'base', 'tree', 'job', 'expected'];
const LEVELS: readonly EvalLevel[] = ['low', 'medium', 'high'];
const isText = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max;
export const hasKeys = (o: unknown, keys: readonly string[]): o is Record<string, unknown> => isPlain(o) && JSON.stringify(Object.keys(o).sort(byCodeUnit)) === JSON.stringify([...keys].sort(byCodeUnit));
const isIsoAt = (v: unknown): boolean => typeof v === 'string' && !Number.isNaN(new Date(v).getTime()) && new Date(v).toISOString() === v;

/** What is wrong with case.json's fields, each as `<field> <what is wrong>`, in EVAL_FIELDS order, then unknown keys. */
function evalFieldProblems(c: Record<string, unknown>, id: unknown): string[] {
  const grill = c.stage === 'grill';
  const review = c.stage === 'review';
  const absent = (key: string): boolean => !Object.hasOwn(c, key);
  const sha = /^[0-9a-f]{40}$/;
  const { from, job } = c;
  const checks: [string, boolean, string][] = [
    ['id', typeof c.id === 'string' && EVAL_ID.test(c.id) && c.id === id, `id must match EVAL_ID and equal the folder name ${String(id)}`],
    ['stage', grill || review, 'stage must be grill or review'],
    ['agent', grill ? c.agent === 'factory-grill' : !review || c.agent === `factory-reviewer-${String(c.reviewer)}`, 'agent must be factory-grill for a grill case and factory-reviewer-<reviewer> for a review case'],
    ['reviewer', review ? typeof c.reviewer === 'string' && /^[a-z]{2,20}$/.test(c.reviewer) : absent('reviewer'), 'reviewer must be 2 to 20 lower-case letters on a review case and absent on a grill case'],
    ['kind', c.kind === 'planted' || c.kind === 'clean', 'kind must be planted or clean'],
    ['from', hasKeys(from, ['issue', 'round', 'at', 'note']) && [from.issue, from.round].every(countable) && isIsoAt(from.at) && isText(from.note, 1, 300), EVAL_FROM_PROBLEM],
    ['base', typeof c.base === 'string' && sha.test(c.base), 'base must be a commit id of 40 lower-case hex digits'],
    ['tree', review ? typeof c.tree === 'string' && sha.test(c.tree) : absent('tree'), 'tree must be a tree id of 40 lower-case hex digits on a review case and absent on a grill case'],
    ['job', hasKeys(job, ['title', 'type', 'risk', 'pain', 'surfaces']) && isText(job.title, 1, 200) && typeof job.type === 'string' && Object.hasOwn(DEFAULT_CONFIG.playbooks, job.type)
      && isOneOf(LEVELS, job.risk) && isOneOf(LEVELS, job.pain) && Array.isArray(job.surfaces) && job.surfaces.length <= 10 && job.surfaces.every((s: unknown) => typeof s === 'string' && /^[a-z][a-z-]{0,30}$/.test(s)),
    'job must hold title (1 to 200 characters), type (a playbook), risk and pain (low, medium or high) and up to 10 surfaces'],
    ['expected', Array.isArray(c.expected), 'expected must be an array'],
  ];
  const unknown = Object.keys(c).filter((k) => !EVAL_FIELDS.includes(k)).sort(byCodeUnit).map((k) => `${k} is not a field of format 1`);
  return [...checks.filter(([, ok]) => !ok).map(([, , message]) => message), ...unknown];
}

/** What is wrong with one expected finding, each as the text after `expected[<i>] `. */
function expectedProblems(e: unknown, grill: boolean): string[] {
  if (!isPlain(e)) return ['must be an object'];
  const wrong: string[] = [];
  if (Object.keys(e).some((k) => !['key', 'summary', 'terms', 'where', 'section'].includes(k))) wrong.push('may hold only key, summary, terms, where and section');
  if (typeof e.key !== 'string' || !EVAL_ID.test(e.key)) wrong.push('key must match EVAL_ID');
  if (!isText(e.summary, 10, 200)) wrong.push('summary must be 10 to 200 characters');
  const term = (t: unknown): boolean => typeof t === 'string' && isText(evalText(t), 2, 60);
  const terms = Array.isArray(e.terms) && e.terms.length >= 1 && e.terms.length <= 6 && e.terms.every((g: unknown) => Array.isArray(g) && g.length >= 1 && g.length <= 8 && g.every(term));
  if (!terms) wrong.push('terms must be 1 to 6 groups, each of 1 to 8 terms of 2 to 60 characters');
  const line = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= 999999999;
  const entry = (w: unknown): boolean => isPlain(w) && Object.keys(w).every((k) => ['path', 'from', 'to'].includes(k)) && typeof w.path === 'string' && citationPath(w.path)?.path === w.path
    && ((w.from === undefined && w.to === undefined) || (line(w.from) && line(w.to) && w.from <= w.to));
  if (e.where !== undefined && !(Array.isArray(e.where) && e.where.length >= 1 && e.where.length <= 5 && e.where.every(entry))) wrong.push('where must be 1 to 5 entries, each a repository path with a folder and an extension, and optionally from and to lines');
  if (e.section !== undefined && !(grill && isOneOf(['gap', 'question', 'any'], e.section))) wrong.push('section must be gap, question or any, and only on a grill case');
  for (const g of listOf(e.terms)) {
    for (const t of listOf(g)) {
      if (typeof t === 'string' && EVAL_TEMPLATE_WORDS.includes(evalText(t))) wrong.push(`term ${t} is a word of the output template, so every finding holds it`);
    }
  }
  return wrong;
}

/** What is wrong with one eval case folder, `{ id, files }`: its name, and each path under it mapped to its UTF-8 text or
 * null. `[{ rule, message }]` in a fixed order: file contents, case-json (which stops the rest), field, unknown-file,
 * missing-file, kind-expected, expected, duplicate-key, weak-matcher, reference-stale. Never throws. */
export function evalCaseProblems(input: unknown): EvalCaseProblem[] {
  const problems: EvalCaseProblem[] = [];
  const add = (rule: string, message: string): void => { problems.push({ rule, message }); };
  try {
    const id = isPlain(input) ? input.id : undefined;
    const given = isPlain(input) ? input.files : undefined;
    const files: Record<string, unknown> = isPlain(given) ? given : {};
    const paths = Object.keys(files).sort(byCodeUnit);
    for (const p of paths) {
      const text = files[p];
      if (typeof text !== 'string') { add('unreadable-file', `\`${p}\` cannot be read as UTF-8 text.`); continue; }
      const secret = scanSecrets(text)[0];
      if (secret) add('secret', `\`${p}\` line ${secret.line} looks like a credential (${secret.rule}).`);
      const personal = personalData(text);
      if (personal.length) add('personal-data', `\`${p}\` holds personal data (${personal.join(', ')}).`);
    }
    const raw = Object.hasOwn(files, 'case.json') ? files['case.json'] : null;
    const broken = {};
    let c: unknown;
    try { c = typeof raw === 'string' ? JSON.parse(raw) : undefined; } catch { c = broken; }
    const stop = typeof raw !== 'string' ? 'case.json is missing.' : c === broken ? 'case.json is not valid JSON.'
      : !isPlain(c) ? 'case.json is not a JSON object.' : c.format !== 1 ? `case.json has format ${JSON.stringify(c.format)}; this reader reads format 1.` : null;
    // A case.json that is not an object always has a stop message; the second test only tells the type checker so.
    if (stop !== null || !isPlain(c)) { add('case-json', stop ?? 'case.json is not a JSON object.'); return problems; }
    for (const message of evalFieldProblems(c, id)) add('field', `case.json: ${message}.`);
    const stage = c.stage === 'grill' || c.stage === 'review' ? c.stage : null;
    if (stage) {
      const { required, optional } = EVAL_INPUTS[stage];
      const patch = stage === 'review' ? ['change.patch'] : [];
      const allowed = ['case.json', 'reference.md', ...patch, ...[...required, ...optional].map((n) => `inputs/${n}`)];
      for (const p of paths) if (!allowed.includes(p)) add('unknown-file', `\`${p}\` is not a file a ${stage} case may hold.`);
      for (const p of ['reference.md', ...patch, ...required.map((n) => `inputs/${n}`)].sort(byCodeUnit)) if (!Object.hasOwn(files, p)) add('missing-file', `\`${p}\` is missing.`);
    }
    const expected = c.expected;
    if (Array.isArray(expected)) {
      const n = expected.length;
      if ((c.kind === 'planted' && (n < 1 || n > 10)) || (c.kind === 'clean' && n > 0)) add('kind-expected', `case.json: a ${String(c.kind)} case needs ${c.kind === 'planted' ? '1 to 10' : 'no'} expected findings; it has ${n}.`);
      const sound = expected.map((e: unknown, i: number) => {
        const wrong = expectedProblems(e, stage === 'grill');
        for (const w of wrong) add('expected', `case.json: expected[${i}] ${w}.`);
        return !wrong.length;
      });
      const keys = new Set<string>();
      expected.forEach((e: unknown, i: number) => {
        if (!isPlain(e) || typeof e.key !== 'string') return;
        if (keys.has(e.key)) add('duplicate-key', `case.json: expected[${i}] key ${e.key} is used more than once.`);
        keys.add(e.key);
      });
      // A sound entry is a plain object with a list of terms; the isPlain and isArray tests only tell the type checker so.
      expected.forEach((e: unknown, i: number) => {
        if (sound[i] && isPlain(e) && Array.isArray(e.terms) && e.terms.length < 2 && e.where === undefined) add('weak-matcher', `case.json: expected[${i}] (${String(e.key)}) needs at least 2 term groups, or 1 group and a where.`);
      });
    }
    if (problems.length) return problems;
    const s = scoreEvalAttempt(c, files['reference.md']);
    const details = s.status !== 'scored' ? ['unreadable'] : [
      ...(s.verdict.right ? [] : [`verdict ${String(s.verdict.got)} (expected ${String(s.verdict.expected)})`]),
      ...(s.missed.length ? [`missed ${s.missed.join(', ')}`] : []),
      ...(c.kind === 'clean' && s.findings ? [`${s.findings} finding(s) on a clean case`] : []),
      ...(s.formatProblems ? [`${s.formatProblems} format problem(s)`] : []),
    ];
    if (details.length) add('reference-stale', `reference.md no longer scores as the case expects: ${details.join('; ')}.`);
    return problems;
  } catch {
    return problems.length ? problems : [{ rule: 'case-json', message: 'case.json is missing.' }];
  }
}
