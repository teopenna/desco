// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Job records (E1.1): when a job reaches a decision (merged, rejected, split, needs a human), its stage files are
// published under jobs/<id>/ on an orphan records branch, so a teammate who did not run the job can read every stage
// file from its pull request. This module decides what a record holds; job.mjs writes and pushes it.
import { isPlain } from './values.mts';
import type { HistoryEntry, Job, SecretScan } from './types.mts';

/** A job that may be missing: job.json could not be read. */
type MaybeJob = Job | null | undefined;

/** One file of a record. */
export interface RecordFile {
  name: string;
  text: string;
}

/** A file the secrets scan kept out of a record: its name, the first rule it broke and where, never its text. */
export interface WithheldFile {
  name: string;
  rule: string | undefined;
  line: number | null;
}

export const RECORDS_DEFAULTS = Object.freeze({ enabled: false, branch: 'factory-records' });

// The stage files a record publishes, by name. Anything else in a job folder (briefs, context and atlas packs, lesson
// sets, probes, gate logs, files a later change adds) stays on the machine that ran the job.
const RECORD_FILE = /^(?:issue|intake|decompose|design|spec|decision|pr)\.md$|^tickets\.json$|^evidence-\d+\.json$|^(?:design|spec|grill|build|gate|base|feedback)-\d+\.md$|^review-\d+-[a-z][a-z0-9-]*\.md$/;
export const isRecordFile = (name: unknown): name is string => typeof name === 'string' && RECORD_FILE.test(name);

// The job.json fields a record publishes. A field added later is left out until it is named here. updatedAt is not one:
// it changes at every save, so a republished record would never be unchanged.
const RECORD_FIELDS = ['id', 'issue', 'url', 'title', 'type', 'risk', 'pain', 'surfaces', 'base', 'branch', 'stage', 'prevStage', 'waitingFor',
  'blockedReason', 'round', 'specRound', 'createdAt', 'history', 'reviewers', 'verdicts', 'panels', 'gateFailures', 'mistakes',
  'approval', 'planApproved', 'mergedBy', 'filesChanged'];

// The stages a record is published at.
export const RECORD_STAGES: readonly string[] = Object.freeze(['merged', 'rejected', 'split', 'needs-human']);
export const RECORD_SUMMARY_MAX = 12000;

/** What is wrong with the `records` block: enabled is a boolean, branch one ref segment. */
export function recordsConfigProblems(cfg: unknown): string[] {
  const records = isPlain(cfg) ? cfg.records : undefined;
  if (records === undefined) return [];
  if (!isPlain(records)) return ['records must be an object with enabled and branch.'];
  const problems: string[] = [];
  if (records.enabled !== undefined && typeof records.enabled !== 'boolean') problems.push(`records.enabled must be true or false (it is ${JSON.stringify(records.enabled)}).`);
  if (records.branch !== undefined && !(typeof records.branch === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(records.branch) && !records.branch.endsWith('.lock'))) {
    problems.push(`records.branch must be one branch name of letters, digits, '.', '_' and '-' (it is ${JSON.stringify(records.branch)}).`);
  }
  for (const key of Object.keys(records)) if (!['enabled', 'branch'].includes(key)) problems.push(`records has an unknown key ${JSON.stringify(key)}; it takes enabled and branch.`);
  return problems;
}

/** A home folder outside the blanked roots (Users/<name> or home/<name>, either slash, any drive) becomes <home>. */
export function blankHomes(text: unknown): string {
  return String(text).replace(/(?:[A-Za-z]:)?[\\/]+(?:Users|home)[\\/]+[^\\/\s"'`<>|]+/gi, '<home>');
}

/** The last history entry at a record stage, or null. */
const lastDecision = (job: MaybeJob): HistoryEntry | null => (Array.isArray(job?.history) ? job.history.findLast((h) => typeof h?.stage === 'string' && RECORD_STAGES.includes(h.stage)) ?? null : null);

/** Has the job reached a decision its record does not cover yet? A needs-human entered twice counts twice. */
export function isNewDecision(job: MaybeJob): boolean {
  const d = lastDecision(job);
  return Boolean(d && typeof d.at === 'string' && d.at !== job?.record?.decisionAt);
}

/**
 * The web address of a job's record, from the pull request's or the ticket's address and the code host's type, or
 * null when neither gives a repository address.
 */
export function recordLink(job: MaybeJob, branch: string, hostType = 'github'): string | null {
  if (!job) return null;
  for (const url of [job.pr?.url, job.url]) {
    if (typeof url !== 'string') continue;
    const m = /^(https:\/\/[^\s?#]+?)\/(?:pull|issues|-\/merge_requests|-\/issues|pullrequest)\/\d+\/?$/.exec(url);
    if (!m) continue;
    const id = encodeURIComponent(String(job.id));
    if (hostType === 'gitlab') return `${m[1]}/-/tree/${branch}/jobs/${id}`;
    if (hostType === 'azure') return `${m[1]}?path=/jobs/${id}&version=GB${encodeURIComponent(branch)}`;
    return `${m[1]}/tree/${branch}/jobs/${id}`;
  }
  return null;
}

/** The job.json a record publishes: the named fields only, the pull request as its number and address. */
export function recordProjection(job: MaybeJob): Record<string, unknown> {
  const out: Record<string, unknown> = { recordVersion: 1 };
  for (const key of RECORD_FIELDS) if (job?.[key] !== undefined) out[key] = job[key];
  if (job?.pr) out.pr = { number: job.pr.number ?? null, url: job.pr.url ?? null };
  if (job?.lastGate) {
    const g = job.lastGate;
    out.lastGate = { round: g.round ?? null, head: g.head ?? null, base: g.base ?? null, checks: (Array.isArray(g.checks) ? g.checks : []).map((c) => ({ set: c.set, cmd: c.cmd, pass: c.pass, code: c.code, ms: c.ms })) };
  }
  return out;
}

const cut = (s: unknown, n: number): string => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The Markdown summary of a job, from job.json only, at most RECORD_SUMMARY_MAX characters. */
export function recordSummary(job: MaybeJob, where: string): string {
  const history = Array.isArray(job?.history) ? job.history : [];
  const shown = history.slice(-60);
  const lines = [`## Job ${job?.id}: ${cut(job?.title, 200)}`, '', `**Stage:** ${job?.stage} | **Kind:** ${job?.type} | **Risk:** ${job?.risk} | **Spec rounds:** ${job?.specRound ?? 0} | **Review rounds:** ${job?.round ?? 0} | **Gate failures:** ${job?.gateFailures ?? 0}`, ''];
  lines.push('### Timeline', '');
  if (history.length > shown.length) lines.push(`(${history.length - shown.length} earlier entries)`);
  for (const h of shown) lines.push(`- ${h?.at ?? '?'} ${h?.stage ?? '?'}${h?.by ? ` (${cut(h.by, 60)})` : ''}${h?.note ? `: ${cut(h.note, 200)}` : ''}`);
  const gate = job?.lastGate;
  if (gate?.checks?.length) lines.push('', `### Last gate${gate.head ? ` on ${String(gate.head).slice(0, 7)}` : ''}`, '', ...gate.checks.map((c) => `- \`${cut(c.cmd, 120)}\`: ${c.pass ? 'passed' : 'FAILED'}`));
  const rounds = Object.entries(isPlain(job?.verdicts) ? job.verdicts : {}).filter(([, v]) => isPlain(v) && Object.keys(v).length);
  if (rounds.length) lines.push('', '### Reviews', '', ...rounds.map(([r, v]) => `- Round ${r}: ${Object.entries(v).map(([n, x]) => `${n} ${x?.verdict}`).join(', ')}`));
  const who = [job?.approval?.decidedBy && `approval decided by ${job.approval.decidedBy}`, job?.planApproved && 'plan approved by a human', job?.mergedBy && `merged by ${job.mergedBy}`].filter(Boolean);
  if (who.length) lines.push('', `**Decided:** ${who.join('; ')}`);
  lines.push('', `**Record:** ${where}`);
  const text = lines.join('\n');
  return text.length > RECORD_SUMMARY_MAX ? `${text.slice(0, RECORD_SUMMARY_MAX - 12)}\n(truncated)` : text;
}

/**
 * What a record publishes: `files` is { name: text } as read from the job folder. Every allowlisted file and the job.json
 * projection go through `blank` (the local roots, then home folders) and the secrets scan `scan`; a file the scan flags
 * is withheld and listed by name, rule and line, never its text. index.md (the summary and both lists) comes first.
 * Pure apart from the two functions it is given.
 */
export function buildRecord(job: MaybeJob, files: unknown, { blank, scan, where }: { blank: (text: string) => string; scan: SecretScan; where: string }): { files: RecordFile[]; withheld: WithheldFile[] } {
  const clean = (text: unknown): string => blankHomes(blank(String(text)));
  const out: RecordFile[] = [];
  const withheld: WithheldFile[] = [];
  const given = isPlain(files) ? files : {};
  const take = (name: string, text: string): void => {
    const hits = scan(text);
    if (hits.length) withheld.push({ name, rule: hits[0]?.rule, line: hits[0]?.line ?? null });
    else out.push({ name, text });
  };
  for (const name of Object.keys(given).filter(isRecordFile).sort()) take(name, clean(given[name]));
  // Each string value is blanked on its own, so a path's escaped backslashes in JSON never meet the blanking.
  const walk = (v: unknown): unknown => (typeof v === 'string' ? clean(v) : Array.isArray(v) ? v.map(walk) : isPlain(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  take('job.json', `${JSON.stringify(walk(recordProjection(job)), null, 2)}\n`);
  const index = [clean(recordSummary(job, where)), '', '### Files', '', ...out.map((f) => `- [${f.name}](${f.name})`),
    ...(withheld.length ? ['', '### Withheld (the secrets scan flagged them)', '', ...withheld.map((w) => `- ${w.name}: ${w.rule}${w.line ? `, line ${w.line}` : ''}`)] : [])].join('\n');
  return { files: [{ name: 'index.md', text: `${index}\n` }, ...out], withheld };
}
