// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Team mode, step A (E6.1): several people each run a factory on one repository, and two instances must never build the
// same ticket. With team.claim on, an instance claims a ticket with a comment holding `Factory-Claim: <instance>
// <nonce>` before it starts a job, reads the comments back, and keeps the ticket only when its claim is the earliest
// live one; it posts `Factory-Release: <instance> <nonce>` when the job ends. A claim whose ticket has had no comment
// at all for team.claimHours is stale (its instance is gone), and the next claim wins.
import type { Job, SecretScan } from './types.mts';
import { isPlain, wholeIn } from './values.mts';

/** A live claim on a ticket: who made it, its nonce, and the comment's time as the tracker gave it. */
export interface Claim {
  instance: string;
  nonce: string;
  at: unknown;
}

/** One shared job as `team` lists it. */
export interface TeamRow {
  id: string;
  stage: string | null;
  title: string | null;
  issue: unknown;
  instance: string | null;
  updatedAt: string | null;
  here: boolean;
}

const CLAIM = /^Factory-Claim: (\S+) (\S+)$/;
const RELEASE = /^Factory-Release: (\S+) (\S+)$/;
// An instance name: letters, digits, '.', '_' or '-', so it reads as one word in a claim line.
const INSTANCE = /^[A-Za-z0-9._-]{1,64}$/;
export const DEFAULT_CLAIM_HOURS = 72;

/** What is wrong with the `team` block: claim, assignedOnly and share are booleans, claimHours a whole number from 1 to 720. */
export function teamConfigProblems(cfg: unknown): string[] {
  const team = isPlain(cfg) ? cfg.team : undefined;
  if (team === undefined) return [];
  if (!isPlain(team)) return ['team must be an object with claim, claimHours, assignedOnly and share.'];
  const problems: string[] = [];
  for (const key of ['claim', 'assignedOnly', 'share']) {
    if (team[key] !== undefined && typeof team[key] !== 'boolean') problems.push(`team.${key} must be true or false (it is ${JSON.stringify(team[key])}).`);
  }
  if (team.claimHours !== undefined && !wholeIn(team.claimHours, 1, 720)) {
    problems.push(`team.claimHours must be a whole number of hours from 1 to 720 (it is ${JSON.stringify(team.claimHours)}).`);
  }
  for (const key of Object.keys(team)) if (!['claim', 'claimHours', 'assignedOnly', 'share'].includes(key)) problems.push(`team has an unknown key ${JSON.stringify(key)}; it takes claim, claimHours, assignedOnly and share.`);
  return problems;
}

/** Is this a usable instance name? FACTORY_INSTANCE must be one; the factory makes one otherwise. */
export const isInstanceName = (s: unknown): s is string => typeof s === 'string' && INSTANCE.test(s);

export const claimLine = (instance: string, nonce: string): string => `Factory-Claim: ${instance} ${nonce}`;
export const releaseLine = (instance: string, nonce: string): string => `Factory-Release: ${instance} ${nonce}`;

/**
 * Who holds a ticket, from its comments in the tracker's order (oldest first): the earliest claim no release names,
 * as `{ instance, nonce, at }`, or null. Every claim is stale, and the holder null, when the newest comment is older
 * than claimHours at `now` (ms); a comment whose time cannot be read never makes a claim stale.
 */
export function claimHolder(comments: unknown, { now, claimHours = DEFAULT_CLAIM_HOURS }: { now?: number; claimHours?: number } = {}): Claim | null {
  const list: Record<string, unknown>[] = Array.isArray(comments) ? comments.filter(isPlain) : [];
  const claims: Claim[] = [];
  const released = new Set<string>();
  for (const c of list) {
    for (const line of String(c.body ?? '').split(/\r?\n/)) {
      const claim = CLAIM.exec(line.trim());
      if (claim?.[1] !== undefined && claim[2] !== undefined) claims.push({ instance: claim[1], nonce: claim[2], at: c.createdAt ?? null });
      const release = RELEASE.exec(line.trim());
      if (release?.[2] !== undefined) released.add(release[2]);
    }
  }
  const live = claims.filter((c) => !released.has(c.nonce));
  const first = live[0];
  if (first === undefined) return null;
  // Date.parse reads its argument as a string, so a time that is not one reads as no time.
  const newest = Math.max(...list.map((c) => Date.parse(String(c.createdAt))).filter(Number.isFinite));
  if (Number.isFinite(newest) && typeof now === 'number' && Number.isFinite(now) && now - newest > claimHours * 3_600_000) return null;
  return first;
}

// ---------------------------------------------------------------- shared job state (E6.2)

// Where a shared job lives on the remote: its folder as one commit, and its branch's work.
export const SHARE_REF = 'refs/factory/jobs/';
export const WORK_REF = 'refs/factory/work/';
// A job id as job.mjs makes them: the only names a shared ref may carry, so a ref name can never climb out of jobs/.
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
export const isJobId = (s: unknown): s is string => typeof s === 'string' && JOB_ID.test(s) && !s.includes('..');

/**
 * Whether one file of a job folder is shared, given its text with the local roots already blanked: logs (the gate's
 * raw check output) and temporary files never are, nor is a file the secrets scan flags, nor a name that is not a
 * plain file name. Returns `{ share: true }` or `{ share: false, reason }`.
 */
export function shareDecision(name: string, text: string, scan: SecretScan): { share: true } | { share: false; reason: string } {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return { share: false, reason: 'not a plain file name' };
  if (/\.(log|tmp)$/.test(name)) return { share: false, reason: 'raw output stays on the machine that ran it' };
  const hits = scan(text);
  if (hits.length) return { share: false, reason: `the secrets scan flags it (${[...new Set(hits.map((h) => h.rule))].join(', ')})` };
  return { share: true };
}

/**
 * The team's jobs, one row each, from the shared records (`{ id, job, shared }`, `shared` being who shared it and
 * when) and this checkout's own job ids: running ones first, then by last update, newest first. A record whose job.json
 * cannot be read is listed with a null stage, so a bad record is seen rather than hidden.
 */
export function teamRows(records: { id: string; job?: Job | null; shared?: { instance?: unknown } | null }[], localIds: Iterable<string>): TeamRow[] {
  const local = new Set(localIds);
  const rows: TeamRow[] = records.map(({ id, job, shared }) => ({
    id,
    stage: typeof job?.stage === 'string' ? job.stage : null,
    title: typeof job?.title === 'string' ? job.title : null,
    issue: job?.issue ?? null,
    instance: typeof shared?.instance === 'string' ? shared.instance : null,
    updatedAt: typeof job?.updatedAt === 'string' ? job.updatedAt : null,
    here: local.has(id),
  }));
  const done = (r: TeamRow): boolean => r.stage !== null && ['merged', 'rejected', 'split'].includes(r.stage);
  return rows.sort((a, b) => Number(done(a)) - Number(done(b)) || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || a.id.localeCompare(b.id));
}
