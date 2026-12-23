// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The release station (factory/bin/release.mjs): which merged jobs a release takes, the version it gets, and the notes
// it carries. The record of what was released is git itself: each release is an annotated tag whose message ends in
// one `Factory-Job: <id>` line per job, so the jobs a release took are read back from the tags.
import type { Job } from './types.mts';
import { isOneOf, isPlain, wholeIn } from './values.mts';

/** A release version: major, minor, patch. */
export type Version = [number, number, number];
export type Bump = 'major' | 'minor' | 'patch';
export type Station = 'staging' | 'production';

/** One line of the deploy log. */
export interface DeployEntry {
  station?: string;
  tag?: string;
  ok?: boolean;
  [key: string]: unknown;
}

/** What a rollback did, for a failure ticket. */
export interface RollbackResult {
  ran?: boolean;
  ok?: boolean;
  to?: string | null;
}

/** A job whose changes a stack trace names. */
export interface Suspect {
  id: unknown;
  paths: string[];
  score: number;
}

/** One production error as the watch reads it. */
export interface WatchError {
  key: string;
  title?: unknown;
  body?: unknown;
  firstSeen?: unknown;
  [key: string]: unknown;
}

/** A ticket to file. */
export interface TicketDraft {
  title: string;
  body: string;
}
import { ticketRef } from './base.mts';

export const RELEASE_TRAILER = 'Factory-Job';
export const BUMPS: readonly Bump[] = ['major', 'minor', 'patch'];
const PREFIX = /^[A-Za-z0-9._/-]{0,20}$/;
const SECTIONS: readonly (readonly [string, string])[] = [['feature', 'Features'], ['bug', 'Fixes'], ['refactor', 'Changes'], ['docs', 'Documentation'], ['chore', 'Chores']];

/** What is wrong with the `release` block: tagPrefix is up to 20 letters, digits, `.`, `_`, `/` or `-`. */
export function releaseConfigProblems(cfg: unknown): string[] {
  const release = isPlain(cfg) ? cfg.release : undefined;
  if (release === undefined) return [];
  if (!isPlain(release)) return ['release must be an object.'];
  const problems: string[] = [];
  if (release.tagPrefix !== undefined && !(typeof release.tagPrefix === 'string' && PREFIX.test(release.tagPrefix))) {
    problems.push(`release.tagPrefix must be up to 20 letters, digits, ".", "_", "/" or "-", such as "v" (it is ${JSON.stringify(release.tagPrefix)}).`);
  }
  return problems;
}

/** The [major, minor, patch] of a tag that is exactly `<prefix>X.Y.Z`, or null. */
export function parseVersion(tag: unknown, prefix = 'v'): Version | null {
  if (typeof tag !== 'string' || !tag.startsWith(prefix)) return null;
  const m = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.exec(tag.slice(prefix.length));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Orders two [major, minor, patch] versions. */
const compareVersions = (a: Version, b: Version): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The highest release among `tags`, as `{ tag, version }`, or null when none is a release tag. */
export function latestRelease(tags: unknown, prefix = 'v'): { tag: string; version: Version } | null {
  let best: { tag: string; version: Version } | null = null;
  for (const tag of Array.isArray(tags) ? tags : []) {
    const version = parseVersion(tag, prefix);
    if (!version) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { tag, version };
  }
  return best;
}

/** The bump a release takes: `forced` when it is one of BUMPS, else minor when any job is a feature, else patch. */
export function releaseBump(jobs: unknown, forced: unknown = null): Bump {
  if (isOneOf(BUMPS, forced)) return forced;
  return (Array.isArray(jobs) ? jobs : []).some((j: unknown) => isPlain(j) && j.type === 'feature') ? 'minor' : 'patch';
}

/** The version after `current` ([x, y, z] or null for a first release, which is 0.1.0, or 1.0.0 for major). */
export function nextVersion(current: Version | null | undefined, bump: string): string {
  if (!current) return bump === 'major' ? '1.0.0' : '0.1.0';
  const [x, y, z] = current;
  if (bump === 'major') return `${x + 1}.0.0`;
  if (bump === 'minor') return `${x}.${y + 1}.0`;
  return `${x}.${y}.${z + 1}`;
}

/** The job ids the release tags' messages name in their `Factory-Job:` lines. */
export function releasedJobIds(messages: unknown): Set<string> {
  const ids = new Set<string>();
  for (const text of Array.isArray(messages) ? messages : []) {
    for (const line of String(text ?? '').split(/\r?\n/)) {
      const m = new RegExp(`^${RELEASE_TRAILER}: (\\S+)$`).exec(line.trim());
      if (m?.[1] !== undefined) ids.add(m[1]);
    }
  }
  return ids;
}

/** When a job reached merged (ISO), from its history, or null. */
export function mergedAt(job: Job | null | undefined): string | null {
  const history = Array.isArray(job?.history) ? job.history : [];
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry?.stage === 'merged' && typeof entry.at === 'string') return entry.at;
  }
  return null;
}

/** The merged jobs no release took yet, oldest merge first. */
export function unreleasedJobs(jobs: unknown, released: ReadonlySet<string>): Job[] {
  const list: unknown[] = Array.isArray(jobs) ? jobs : [];
  return list
    .filter((j): j is Job & { id: string } => isPlain(j) && j.stage === 'merged' && typeof j.id === 'string' && !released.has(j.id))
    .sort((a, b) => String(mergedAt(a) ?? '').localeCompare(String(mergedAt(b) ?? '')));
}

/** One job as a line of the notes: its title and ticket, its pull request when it had one, and its job id. */
function noteLine(job: Job): string {
  const ticket = job.issue !== null && job.issue !== undefined ? ` (${ticketRef(job.issue)})` : '';
  const pull = typeof job.pr?.url === 'string' ? `[pull request](${job.pr.url}), ` : '';
  return `- ${String(job.title ?? job.id).replace(/\s+/g, ' ').trim()}${ticket}: ${pull}job \`${job.id}\``;
}

/**
 * The release notes for `tag`: the jobs grouped by type (features, fixes, changes, documentation, chores, then any
 * other), each linked to its pull request and named by its job id, then one `Factory-Job:` line per job.
 */
export function releaseNotes({ tag, date, jobs }: { tag: string; date: string; jobs: Job[] }): string {
  const lines = [`# ${tag} (${date})`, ''];
  const known = SECTIONS.map(([type]) => type);
  const groups: readonly (readonly [string, string])[] = [...SECTIONS, ['other', 'Other']];
  for (const [type, heading] of groups) {
    const taken = jobs.filter((j) => (type === 'other' ? !(typeof j.type === 'string' && known.includes(j.type)) : j.type === type));
    if (!taken.length) continue;
    lines.push(`## ${heading}`, '', ...taken.map(noteLine), '');
  }
  lines.push(...jobs.map((j) => `${RELEASE_TRAILER}: ${j.id}`));
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- deploy stations (E7.2, E7.3)

export const STATIONS: readonly Station[] = ['staging', 'production'];
const CHECK_KEYS = ['name', 'url', 'cmd', 'attempts', 'waitSeconds'];
const EVIDENCE_LINES = 60;

/** A station's watch block: minutes and intervalSeconds, health checks as smoke checks, and an errors source. */
function watchProblems(at: string, w: unknown, command: (v: unknown) => boolean): string[] {
  if (!isPlain(w)) return [`${at}.watch must be an object with minutes, health and errors.`];
  const problems: string[] = [];
  if (w.minutes !== undefined && !wholeIn(w.minutes, 1, 1440)) problems.push(`${at}.watch.minutes must be a whole number of minutes from 1 to 1440 (it is ${JSON.stringify(w.minutes)}).`);
  if (w.intervalSeconds !== undefined && !wholeIn(w.intervalSeconds, 10, 3600)) problems.push(`${at}.watch.intervalSeconds must be a whole number from 10 to 3600 (it is ${JSON.stringify(w.intervalSeconds)}).`);
  if (w.health !== undefined && !(Array.isArray(w.health) && w.health.every((c: unknown) => isPlain(c) && ((typeof c.url === 'string' && /^https?:\/\/\S+$/.test(c.url)) !== command(c.cmd)) && Object.keys(c).every((k) => CHECK_KEYS.includes(k))))) {
    problems.push(`${at}.watch.health must be a list of checks, each with a name and exactly one of url or cmd.`);
  }
  const e = w.errors;
  const ok = e === undefined || (isPlain(e) && ((e.type === 'sentry' && typeof e.org === 'string' && e.org && typeof e.project === 'string' && e.project) || (e.type === 'command' && command(e.cmd))));
  if (!ok) problems.push(`${at}.watch.errors must be { "type": "sentry", "org", "project" } (with SENTRY_AUTH_TOKEN in the environment) or { "type": "command", "cmd" } printing a JSON list of { key, title, body, firstSeen, files }.`);
  for (const key of Object.keys(w)) if (!['minutes', 'intervalSeconds', 'health', 'errors'].includes(key)) problems.push(`${at}.watch has an unknown key ${JSON.stringify(key)}; it takes minutes, intervalSeconds, health and errors.`);
  return problems;
}

/** One station's problems: a deploy command, smoke checks each with exactly one url or cmd, and for production a rollback. */
function stationProblems(name: Station, s: unknown): string[] {
  const at = `deploy.${name}`;
  if (!isPlain(s)) return [`${at} must be an object with deploy and smoke.`];
  const problems: string[] = [];
  const command = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';
  if (!command(s.deploy)) problems.push(`${at}.deploy must be the command that deploys the release (it gets the tag in FACTORY_RELEASE_TAG).`);
  if (s.smoke !== undefined) {
    const ok = Array.isArray(s.smoke) && s.smoke.every((c: unknown) => isPlain(c)
      && (c.name === undefined || (typeof c.name === 'string' && c.name.trim() !== ''))
      && ((typeof c.url === 'string' && /^https?:\/\/\S+$/.test(c.url)) !== (command(c.cmd)))
      && Object.keys(c).every((k) => CHECK_KEYS.includes(k))
      && (c.attempts === undefined || wholeIn(c.attempts, 1, 20))
      && (c.waitSeconds === undefined || wholeIn(c.waitSeconds, 0, 300)));
    if (!ok) problems.push(`${at}.smoke must be a list of checks, each with a name and exactly one of url (an http or https address that must answer 2xx) or cmd (a command that must exit 0), and optionally attempts (1 to 20) and waitSeconds (0 to 300).`);
  }
  if (s.watch !== undefined) problems.push(...watchProblems(at, s.watch, command));
  if (name === 'production' && !command(s.rollback)) problems.push(`${at}.rollback must be the command that puts the previous release back (it gets that tag in FACTORY_RELEASE_TAG and the failed one in FACTORY_FAILED_TAG).`);
  if (name === 'staging' && s.rollback !== undefined && !command(s.rollback)) problems.push(`${at}.rollback must be a command when it is set.`);
  return problems;
}

/** What is wrong with the `deploy` block: optional; staging and production, each a station. */
export function deployConfigProblems(cfg: unknown): string[] {
  const deploy = isPlain(cfg) ? cfg.deploy : undefined;
  if (deploy === undefined) return [];
  if (!isPlain(deploy)) return ['deploy must be an object with staging and production.'];
  const problems: string[] = [];
  for (const key of Object.keys(deploy)) if (!isOneOf(STATIONS, key)) problems.push(`deploy has an unknown key ${JSON.stringify(key)}; it takes staging and production.`);
  for (const name of STATIONS) if (deploy[name] !== undefined) problems.push(...stationProblems(name, deploy[name]));
  return problems;
}

/** The release last deployed to `station` and passing its checks, from the deploy log, or null. */
export function lastDeployed(log: unknown, station: string): unknown {
  const entries: unknown[] = Array.isArray(log) ? log : [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (isPlain(entry) && entry.station === station && entry.ok === true) return entry.tag;
  }
  return null;
}

/**
 * May `tag` be promoted to production? Only when it passed staging (when staging is set up) and is not already what
 * production runs. `{ ok: true, previous }`, previous being production's release now (the rollback target), or
 * `{ problem }`.
 */
export function decidePromotion(tag: string, log: unknown, { staging }: { staging?: unknown }): { problem: string } | { ok: true; previous: unknown } {
  const entries: unknown[] = Array.isArray(log) ? log : [];
  if (staging && !entries.some((e) => isPlain(e) && e.station === 'staging' && e.tag === tag && e.ok === true)) {
    return { problem: `${tag} has not passed staging. Deploy it there first: node factory/bin/release.mjs deploy ${tag}` };
  }
  const previous = lastDeployed(entries, 'production');
  if (previous === tag) return { problem: `${tag} is already in production.` };
  return { ok: true, previous };
}

/**
 * The ticket a failed deploy files: what failed and where, the evidence (the last lines of the failing step's output),
 * what the rollback did, and the jobs the release took, so the cause is traceable. Factory-Source keeps it to one
 * ticket per release and station.
 */
export function deployFailureTicket({ tag, station, step, evidence, rollback = null, jobs = [], source = `deploy-${station}-${tag}` }: { tag: string; station: string; step: string; evidence?: unknown; rollback?: RollbackResult | null; jobs?: string[]; source?: string }): TicketDraft {
  const tail = String(evidence ?? '').replace(/\r\n/g, '\n').trimEnd().split('\n').slice(-EVIDENCE_LINES).join('\n');
  const fence = '`'.repeat(Math.max(3, ...[...tail.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  const lines = [
    `The release ${tag} failed on ${station} at ${step}.`, '',
    `## Evidence (the last ${EVIDENCE_LINES} lines of ${step})`, '', fence, tail || '(no output)', fence, '',
  ];
  if (rollback) lines.push('## Rollback', '', rollback.ran ? (rollback.ok ? `Rolled back to ${rollback.to ?? 'the release before'}.` : `The rollback to ${rollback.to ?? 'the release before'} failed too: production needs a person now.`) : 'No rollback ran.', '');
  if (jobs.length) lines.push('## Jobs in this release', '', ...jobs.map((id) => `- \`${id}\``), '');
  lines.push(`Factory-Source: ${source}`);
  return { title: `Deploy of ${tag} to ${station} failed at ${step}`, body: lines.join('\n') };
}

// ---------------------------------------------------------------- watching production (E7.4)

/**
 * A stack frame's file as a repository path: a bundler or app scheme (webpack:///, app:///, file://), a leading ./ and
 * backslashes are taken off. Absolute paths stay absolute; suspectJobs matches them by their ending.
 */
function framePath(file: unknown): string {
  return String(file ?? '').replace(/\\/g, '/').replace(/^[a-z][a-z0-9+.-]*:\/\/\/?/i, '').replace(/^(\.\/)+/, '').replace(/\?.*$/, '');
}

/**
 * The jobs a production error points at: each job of the release whose changed paths a stack frame's file is, or ends
 * with as a whole path segment, with the paths matched and a score, the path segments matched in all (so src/pay.js
 * outweighs a pay.js at the root); highest score first, then release order. Empty when no frame names a changed file.
 */
export function suspectJobs(files: unknown, jobs: unknown): Suspect[] {
  const given: unknown[] = Array.isArray(files) ? files : [];
  const frames = [...new Set(given.map(framePath).filter(Boolean))];
  const out: (Suspect & { order: number })[] = [];
  const list: unknown[] = Array.isArray(jobs) ? jobs : [];
  for (const [order, job] of list.entries()) {
    const changed: unknown[] = isPlain(job) && Array.isArray(job.changedPaths) ? job.changedPaths : [];
    const paths = changed.filter((p): p is string => typeof p === 'string' && p !== '' && frames.some((f) => f === p || f.endsWith(`/${p}`)));
    if (isPlain(job) && paths.length) out.push({ id: job.id, paths, score: paths.reduce((n, p) => n + p.split('/').length, 0), order });
  }
  return out.sort((a, b) => b.score - a.score || a.order - b.order).map(({ id, paths, score }) => ({ id, paths, score }));
}

/** The errors not seen before: those first seen at or after the deploy (when they say), whose key is not in `seen`. */
export function newErrors(errors: unknown, deployedAt: unknown, seen: ReadonlySet<string>): WatchError[] {
  // Date.parse reads its argument as a string, so a time that is not one reads as no time.
  const since = Date.parse(String(deployedAt));
  const list: unknown[] = Array.isArray(errors) ? errors : [];
  return list.filter((e): e is WatchError => isPlain(e) && typeof e.key === 'string' && e.key !== '' && !seen.has(e.key)
    && !(Number.isFinite(since) && Number.isFinite(Date.parse(String(e.firstSeen))) && Date.parse(String(e.firstSeen)) < since));
}

/**
 * The bug ticket for a production error after a release: the error, the release and when it was deployed, the job the
 * stack trace points at (the cause, when one job's changes match best; else every suspect), and every job the release
 * took. Factory-Source keeps it to one ticket per error.
 */
export function watchErrorTicket({ error, tag, deployedAt, jobs, suspects }: { error: WatchError; tag: string; deployedAt: string; jobs: string[]; suspects: Suspect[] }): TicketDraft {
  const title = String(error.title ?? error.key).replace(/\s+/g, ' ').trim().slice(0, 200);
  const lines = [`A production error first seen after ${tag} was deployed (${deployedAt}).`, ''];
  if (error.body) lines.push(String(error.body).trim(), '');
  lines.push('## Cause', '');
  const [top, next] = suspects;
  if (!top) lines.push(`No job's changes appear in the stack trace. The jobs ${tag} took are listed below.`);
  else if (!next || next.score < top.score) lines.push(`Caused by job \`${top.id}\`: the stack trace names ${top.paths.map((p) => `\`${p}\``).join(', ')}, which it changed.`);
  else lines.push('Each of these jobs changed a file the stack trace names:', ...suspects.map((s) => `- \`${s.id}\`: ${s.paths.map((p) => `\`${p}\``).join(', ')}`));
  lines.push('', `## Jobs in ${tag}`, '', ...jobs.map((id) => `- \`${id}\``), '', `Factory-Source: watch-${error.key}`);
  return { title: `Fix: ${title}`, body: lines.join('\n') };
}
