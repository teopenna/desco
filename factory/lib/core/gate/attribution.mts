// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { STAGES } from '../config/index.mts';
import { isOneOf, isPlain } from '../values.mts';

// ---------------------------------------------------------------- commit attribution

/** The git trailers that tie a commit to its job: every commit the factory puts on a job's branch, and the one that lands, end in both. */
export const TRAILER_JOB = 'Factory-Job';
export const TRAILER_STAGE = 'Factory-Stage';

/**
 * How job.mjs reads commits, with `git log -z`: sha, subject, then git's own reading of the Factory-Job, Factory-Stage
 * and Co-authored-by trailers. Fields are split by US (code 31), a trailer's values by RS (code 30); commitRecords splits it.
 */
export const COMMIT_LOG_FORMAT = '%H%x1f%s%x1f%(trailers:key=Factory-Job,valueonly,unfold,separator=%x1e)%x1f%(trailers:key=Factory-Stage,valueonly,unfold,separator=%x1e)%x1f%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x1e)';
const [RECORD_END, FIELD_SEP, VALUE_SEP] = [String.fromCharCode(0), String.fromCharCode(31), String.fromCharCode(30)];

/** One commit as commitRecords reads it from `git log -z --format=<COMMIT_LOG_FORMAT>`. */
export interface CommitRecord {
  sha: string;
  subject: string;
  jobs: string[];
  stages: string[];
  coAuthors: string[];
}

/** A commit decideAttribution lists: its sha and subject. */
export interface AttributedCommit {
  sha: string;
  subject: string;
}

/** decideAttribution's verdict on the commits a job added. */
export interface Attribution {
  pass: boolean;
  jobId: string;
  checked: number;
  missing: AttributedCommit[];
  foreign: (AttributedCommit & { jobs: string[] })[];
  badStage: (AttributedCommit & { stages: string[] })[];
  exempt: AttributedCommit[];
}

/** The two trailer lines for a commit `stage` makes for job `jobId`. Throws on a job id that is empty or not one line, or a stage not in STAGES. */
export function commitTrailers(jobId: unknown, stage: unknown): string {
  if (typeof jobId !== 'string' || !jobId || jobId.replace(LINE_BREAKERS, '') !== jobId) throw new Error('A Factory-Job trailer needs the job id: a non-empty string on one line.');
  if (!isOneOf(STAGES, stage)) throw new Error(`A Factory-Stage trailer names one of the factory's stages: ${STAGES.join(', ')}.`);
  return `${TRAILER_JOB}: ${jobId}\n${TRAILER_STAGE}: ${stage}`;
}

/** `message` with its trailing white space removed, a blank line, then commitTrailers: the last paragraph, where git reads trailers. */
export function withTrailers(message: unknown, jobId: unknown, stage: unknown): string {
  return `${String(message).trimEnd()}\n\n${commitTrailers(jobId, stage)}`;
}

/**
 * The commits in `git log -z --format=<COMMIT_LOG_FORMAT>` output, in its order: `[{ sha, subject, jobs, stages, coAuthors }]`.
 * A record that does not split into exactly five fields (a US in a subject or a value shifts them) keeps its sha and
 * subject and gets no trailer values, so decideAttribution lists it as missing. Anything but a string gives [].
 */
export function commitRecords(text: unknown): CommitRecord[] {
  if (typeof text !== 'string') return [];
  const values = (field: string): string[] => field.split(VALUE_SEP).filter(Boolean);
  return text.split(RECORD_END).filter(Boolean).map((record) => {
    const fields = record.split(FIELD_SEP);
    const [sha = '', subject = '', jobs = '', stages = '', coAuthors = ''] = fields;
    if (fields.length !== 5) return { sha, subject, jobs: [], stages: [], coAuthors: [] };
    return { sha, subject, jobs: values(jobs), stages: values(stages), coAuthors: values(coAuthors) };
  });
}

/**
 * Do the commits a job added carry its trailers? `input` is `{ jobId, commits, exempt }`, the commits as commitRecords
 * reads them. Each commit is missing (no Factory-Job or no Factory-Stage value), else foreign (a Factory-Job value that
 * is not jobId), else badStage (a Factory-Stage value not in STAGES), else passes. Exempt commits are listed, never
 * classified. Never throws for a JSON value.
 */
export function decideAttribution(input: unknown): Attribution {
  const i = isPlain(input) ? input : {};
  const jobId = typeof i.jobId === 'string' ? i.jobId : '';
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const counting = (v: unknown): (AttributedCommit & { jobs: string[]; stages: string[] })[] => (Array.isArray(v) ? v : [])
    .filter((c): c is Record<string, unknown> & { sha: string } => isPlain(c) && typeof c.sha === 'string')
    .map((c) => ({ sha: c.sha, subject: typeof c.subject === 'string' ? c.subject : '', jobs: strings(c.jobs), stages: strings(c.stages) }));
  const commits = counting(i.commits);
  const missing: Attribution['missing'] = [];
  const foreign: Attribution['foreign'] = [];
  const badStage: Attribution['badStage'] = [];
  for (const { sha, subject, jobs, stages } of commits) {
    const others = jobs.filter((j) => j !== jobId);
    const unknown = stages.filter((s) => !isOneOf(STAGES, s));
    if (!jobs.length || !stages.length) missing.push({ sha, subject });
    else if (!jobId || others.length) foreign.push({ sha, subject, jobs: others });
    else if (unknown.length) badStage.push({ sha, subject, stages: unknown });
  }
  const exempt = counting(i.exempt).map(({ sha, subject }) => ({ sha, subject }));
  return { pass: !missing.length && !foreign.length && !badStage.length, jobId, checked: commits.length, missing, foreign, badStage, exempt };
}

const ATTRIBUTION_LINES = 20;

/** The `## Commit attribution` section of a gate file, for a decideAttribution result. '' for anything but a plain object; never throws for a JSON value. */
export function renderAttribution(result: unknown): string {
  if (!isPlain(result)) return '';
  const one = (v: unknown): string => (typeof v === 'string' ? v.replace(LINE_BREAKERS, ' ') : '');
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isPlain) : []);
  const joined = (v: unknown): string => (Array.isArray(v) ? v.map(one).join(', ') : '');
  const commit = (e: Record<string, unknown>): string => `- \`${one(e.sha).slice(0, 7)}\` ${one(e.subject) || '(no subject)'}`;
  const capped = (lines: string[]): string[] => (lines.length > ATTRIBUTION_LINES ? [...lines.slice(0, ATTRIBUTION_LINES), `- and ${lines.length - ATTRIBUTION_LINES} more`] : lines);
  const checked = typeof result.checked === 'number' && Number.isSafeInteger(result.checked) && result.checked >= 0 ? result.checked : 0;
  const failed = [
    ...list(result.missing).map((e) => `${commit(e)}: no Factory-Job or no Factory-Stage trailer`),
    ...list(result.foreign).map((e) => `${commit(e)}: Factory-Job ${joined(e.jobs)} is not this job`),
    ...list(result.badStage).map((e) => `${commit(e)}: Factory-Stage ${joined(e.stages)} is not a factory stage`),
  ];
  const exempt = list(result.exempt).map(commit);
  const out = ['## Commit attribution', '', `Checked ${checked} commit(s) the job added for \`${TRAILER_JOB}: ${one(result.jobId)}\` and a \`${TRAILER_STAGE}\` that names a factory stage: ${failed.length} failed, ${exempt.length} exempt.`];
  if (failed.length) out.push('', 'Failed:', ...capped(failed));
  if (exempt.length) out.push('', "Exempt (reachable from `attribution.exemptHead`: on the branch before this job's trailers were checked, or before a head the factory adopted after review):", ...capped(exempt));
  return out.join('\n');
}

/**
 * The body of the commit that lands on the base: one `* <subject>` line per commit (`input.commits`, oldest first),
 * a blank line, then one trailer paragraph: commitTrailers for `input.jobId` at approve, and each distinct Co-authored-by.
 * Throws whenever commitTrailers does.
 */
export function mergeMessage(input: unknown): string {
  const i = isPlain(input) ? input : {};
  const trailers = commitTrailers(i.jobId, 'approve');
  const one = (v: string): string => v.replace(LINE_BREAKERS, ' ');
  const commits = (Array.isArray(i.commits) ? i.commits : []).filter(isPlain);
  const coAuthors = new Set<string>();
  for (const c of commits) for (const a of Array.isArray(c.coAuthors) ? c.coAuthors : []) if (typeof a === 'string') coAuthors.add(one(a));
  const subjects = commits.map((c) => `* ${typeof c.subject === 'string' ? one(c.subject) : ''}`);
  return [...subjects, ...(subjects.length ? [''] : []), trailers, ...[...coAuthors].map((a) => `Co-authored-by: ${a}`)].join('\n');
}
