#!/usr/bin/env node
// The release station, after merge. `cut` takes every merged job that no release has taken yet, gives the release its
// next version (a feature makes it a minor release, anything else a patch; --bump overrides), writes notes that link
// each job's pull request and name its job id, tags the base branch's tip with an annotated tag carrying the notes,
// pushes the tag, and publishes the release on the code host. It writes no job state: the tags are the record, each
// ending in one `Factory-Job: <id>` line per job it took (releasedJobIds).
//
// The deploy stations follow (`deploy` in the config). With deploy.staging set, `cut` deploys the new release to
// staging and runs its smoke checks, with no human. `promote` is the human gate to production: a person runs it (the
// orchestrator never does on its own), only for a release that passed staging; a failed production check runs the
// rollback to the release before. Every failure files a ticket with the evidence and the jobs the release took. What
// each station runs is kept in .factory/deploys.json (local, like the job folders).
//
//   node factory/bin/release.mjs cut [--bump major|minor|patch] [--dry-run] [--no-deploy]
//   node factory/bin/release.mjs deploy <tag>        deploy a release to staging and check it
//   node factory/bin/release.mjs promote <tag>       a human's approval: deploy a release that passed staging to production
//   node factory/bin/release.mjs watch <tag> [--once]  watch production after a promote: health, and new errors as tickets
//   node factory/bin/release.mjs list | status
//
// `watch` (E7.4) runs for deploy.production.watch.minutes: each round runs the health checks and reads the errors
// first seen since the deploy (Sentry, or a command), and files each new error once as a bug ticket that names the job
// whose changed files its stack trace touches (suspectJobs), with every job the release took.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUMPS,
  STATIONS,
  blankRoots,
  decidePromotion,
  deployConfigProblems,
  deployFailureTicket,
  hostChoice,
  lastDeployed,
  latestRelease,
  newErrors,
  nextVersion,
  parseVersion,
  releaseBump,
  releaseConfigProblems,
  releaseNotes,
  releasedJobIds,
  suspectJobs,
  unreleasedJobs,
  watchErrorTicket,
} from '../lib/core.mts';
import {
  ROOT,
  git,
  gitTry,
  listJobs,
  loadConfig,
  sh,
} from '../lib/env.mts';
import { attempt, baseBranchOf, openCodeHost, openTracker } from '../lib/hosts.mts';
import { dig, isObject, isOneOf, isPlain } from '../lib/core/values.mts';
import type { RollbackResult, Station, TicketDraft } from '../lib/core/release.mts';
import type { ShResult } from '../lib/env.mts';

/** The command line's `--name value` and `--name` flags. */
type Flags = Record<string, string | true>;

/** One smoke or health check from the config: deployConfigProblems has checked its fields. */
interface SmokeCheck {
  name?: string;
  url?: string;
  cmd?: string;
  attempts?: number;
  waitSeconds?: number;
}

/** A deploy station from the config: its deploy command, smoke checks and rollback. */
interface StationSetting {
  deploy: string;
  smoke?: SmokeCheck[];
  rollback?: string;
}

/** Where `watch` reads production's errors: Sentry or a command. */
type ErrorSource = { type: 'command'; cmd: string } | { type: 'sentry'; org: string; project: string; baseUrl?: string };

/** The production watch from the config. */
interface WatchSetting {
  minutes?: number;
  intervalSeconds?: number;
  health?: SmokeCheck[];
  errors?: ErrorSource;
}

const say = (msg: string): void => console.log(msg);
const fail = (msg: string): never => { console.error(`ERROR: ${msg}`); process.exit(1); };

const cfg = loadConfig();
const problems = [...hostChoice(cfg).problems, ...releaseConfigProblems(cfg), ...deployConfigProblems(cfg)];
if (problems.length) fail(problems.join(' '));
const prefixSetting = dig(cfg, 'release', 'tagPrefix');
const prefix = typeof prefixSetting === 'string' ? prefixSetting : 'v';
const hasOrigin = gitTry(['remote', 'get-url', 'origin']).ok;

/** A string field of a config value, or undefined. */
const text = (v: unknown, key: string): string | undefined => { const x = dig(v, key); return typeof x === 'string' ? x : undefined; };
/** A number field of a config value, or undefined. */
const count = (v: unknown, key: string): number | undefined => { const x = dig(v, key); return typeof x === 'number' ? x : undefined; };

/** A list of checks as deployConfigProblems allowed it. */
function checksOf(v: unknown): SmokeCheck[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter(isPlain).map((c) => ({ name: text(c, 'name'), url: text(c, 'url'), cmd: text(c, 'cmd'), attempts: count(c, 'attempts'), waitSeconds: count(c, 'waitSeconds') }));
}

/** The station `name` from the config, or null when it is not set up. */
function stationOf(name: Station): StationSetting | null {
  const s = dig(cfg, 'deploy', name);
  if (!isPlain(s)) return null;
  return { deploy: text(s, 'deploy') ?? '', smoke: checksOf(s.smoke), rollback: text(s, 'rollback') };
}

/** deploy.production.watch from the config, or null. */
function watchOf(): WatchSetting | null {
  const w = dig(cfg, 'deploy', 'production', 'watch');
  if (!isPlain(w)) return null;
  const e = w.errors;
  let errors: ErrorSource | undefined;
  if (isPlain(e) && e.type === 'command') errors = { type: 'command', cmd: text(e, 'cmd') ?? '' };
  else if (isPlain(e) && e.type === 'sentry') errors = { type: 'sentry', org: text(e, 'org') ?? '', project: text(e, 'project') ?? '', baseUrl: text(e, 'baseUrl') };
  return { minutes: count(w, 'minutes'), intervalSeconds: count(w, 'intervalSeconds'), health: checksOf(w.health), errors };
}

/** Every release tag with its message, origin's fetched first when there is one: `[{ tag, message }]`. */
function releaseTags(): { tag: string; message: string }[] {
  if (hasOrigin) gitTry(['fetch', '--quiet', 'origin', '--tags']);
  const out = gitTry(['for-each-ref', 'refs/tags', '--format=%(refname:short)%01%(contents)%02']).out ?? '';
  return out.split('\x02').map((entry) => entry.replace(/^\s+/, '')).filter(Boolean)
    .map((entry) => { const [tag = '', message = ''] = entry.split('\x01'); return { tag, message }; })
    .filter((r) => parseVersion(r.tag, prefix));
}

async function cut(flags: Flags): Promise<void> {
  if (flags.bump !== undefined && !isOneOf(BUMPS, flags.bump)) fail(`--bump must be one of: ${BUMPS.join(', ')}.`);
  const tags = releaseTags();
  const jobs = unreleasedJobs(listJobs(), releasedJobIds(tags.map((t) => t.message)));
  if (!jobs.length) return say('Nothing to release: every merged job is in a release.');
  const latest = latestRelease(tags.map((t) => t.tag), prefix);
  const tag = `${prefix}${nextVersion(latest?.version ?? null, releaseBump(jobs, flags.bump ?? null))}`;
  if (gitTry(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]).ok) fail(`The tag ${tag} already exists but is not a release this factory can read; remove it or pass --bump.`);
  const notes = releaseNotes({ tag, date: new Date().toISOString().slice(0, 10), jobs });
  if (flags['dry-run']) return say(`Would release ${tag} with ${jobs.length} job(s):\n\n${notes}`);

  const pick = baseBranchOf(cfg, openCodeHost(cfg), hasOrigin);
  if (pick.note) say(pick.note);
  const base = pick.branch;
  if (hasOrigin && !gitTry(['fetch', '--quiet', 'origin', base]).ok) fail(`Could not fetch ${base} from origin, so the release would not include what the host merged.`);
  const target = hasOrigin ? `origin/${base}` : base;
  const dir = join(ROOT, '.factory', 'releases');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${tag.replace(/\//g, '_')}.md`);
  writeFileSync(file, notes);
  git(['tag', '-a', tag, '--cleanup=verbatim', '-F', file, target]);
  say(`Released ${tag} at ${git(['rev-parse', '--short', target])} (${base}) with ${jobs.length} job(s): ${jobs.map((j) => j.id).join(', ')}. Notes: ${file}`);
  if (hasOrigin) publish(tag, notes);
  const staging = stationOf('staging');
  if (staging && !flags['no-deploy']) return station(tag, 'staging', staging);
}

/** Pushes the tag and publishes the release on the code host; a failure is said, and the local tag stays. */
function publish(tag: string, notes: string): void {
  const pushed = gitTry(['push', '--quiet', 'origin', `refs/tags/${tag}`]);
  if (!pushed.ok) return say(`The tag is local: pushing it failed (${pushed.err.split(/\r?\n/)[0]}). Push it with: git push origin ${tag}`);
  say('The tag is pushed.');
  const host = openCodeHost(cfg);
  if (!host.enabled) return;
  const published = attempt(() => host.publishRelease({ tag, title: tag, notes }));
  say(published.ok ? (published.value?.url ? `Release: ${published.value.url}` : 'The tag is the release on this host.') : `Publishing the release on the host failed: ${published.err}. The tag carries the notes.`);
}

// ---------------------------------------------------------------- deploy stations

const DEPLOYS = join(ROOT, '.factory', 'deploys.json');
const readLog = (): unknown => (existsSync(DEPLOYS) ? JSON.parse(readFileSync(DEPLOYS, 'utf8')) : []);
function record(entry: Record<string, unknown>): void {
  mkdirSync(join(ROOT, '.factory'), { recursive: true });
  const log = readLog();
  // Only this program writes the log, always as a list: anything else is not overwritten.
  if (!Array.isArray(log)) throw new TypeError('.factory/deploys.json is not a list.');
  writeFileSync(DEPLOYS, `${JSON.stringify([...log, { ...entry, at: new Date().toISOString() }], null, 2)}\n`);
}
/** Output as it may leave the machine: the checkout, temp and home folders blanked to <root>. */
const outward = (output: unknown): string => blankRoots(String(output ?? ''), [ROOT, tmpdir(), homedir()]);
/** Runs a station's command with the release in FACTORY_RELEASE_TAG (and more variables in `extra`). */
function runCommand(cmd: string, vars: Record<string, string>): ShResult {
  const saved = { ...process.env };
  Object.assign(process.env, vars);
  try { return sh(cmd, ROOT); } finally { for (const k of Object.keys(vars)) { const was = saved[k]; if (was === undefined) delete process.env[k]; else process.env[k] = was; } }
}
/** One smoke check: a url must answer 2xx, a cmd exit 0, within its attempts. `{ ok, out }`. */
async function smoke(check: SmokeCheck, vars: Record<string, string>): Promise<{ ok: boolean; out: string }> {
  const attempts = check.attempts ?? 3;
  let out = '';
  for (let i = 0; i < attempts; i++) {
    if (i) await new Promise((done) => setTimeout(done, (check.waitSeconds ?? 5) * 1000));
    if (check.cmd) {
      const r = runCommand(check.cmd, vars);
      out = r.out;
      if (r.code === 0) return { ok: true, out };
      continue;
    }
    try {
      const res = await fetch(String(check.url), { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
      out = `GET ${check.url}: HTTP ${res.status}`;
      if (res.status >= 200 && res.status <= 299) return { ok: true, out };
    } catch (e) {
      out = `GET ${check.url}: ${dig(e, 'cause', 'code') ?? dig(e, 'name') ?? 'failed'}`;
    }
  }
  return { ok: false, out: `${out}\n(after ${attempts} attempt(s))` };
}

/** The job ids a release tag took, read from its message. */
const jobsOf = (tag: string): string[] => [...releasedJobIds([gitTry(['tag', '-l', '--format=%(contents)', tag]).out ?? ''])];

/**
 * Deploys `tag` to a station and runs its smoke checks. On production, `previous` is the release a failure rolls back
 * to. Records the outcome, files a ticket on failure, and exits 1 then.
 */
async function station(tag: string, name: Station, s: StationSetting, previous: string | null = null): Promise<void> {
  const vars = { FACTORY_RELEASE_TAG: tag, FACTORY_DEPLOY_STATION: name };
  say(`Deploying ${tag} to ${name}.`);
  let failure: { step: string; evidence: string } | null = null;
  const ran = runCommand(s.deploy, vars);
  if (ran.code !== 0) failure = { step: 'deploy', evidence: ran.out };
  for (const [i, check] of (failure ? [] : s.smoke ?? []).entries()) {
    const label = `smoke check ${check.name ?? i + 1}`;
    const result = await smoke(check, vars);
    if (!result.ok) { failure = { step: label, evidence: result.out }; break; }
    say(`${label}: passed.`);
  }
  if (!failure) {
    record({ tag, station: name, ok: true });
    return say(`${tag} is on ${name} and passed its checks.`);
  }
  let rollback: RollbackResult | null = null;
  if (s.rollback) {
    const back = runCommand(s.rollback, { FACTORY_RELEASE_TAG: previous ?? '', FACTORY_FAILED_TAG: tag, FACTORY_DEPLOY_STATION: name });
    rollback = { ran: true, ok: back.code === 0, to: previous };
    say(back.code === 0 ? `Rolled ${name} back to ${previous ?? 'the release before'}.` : `The rollback on ${name} failed too (exit ${back.code}).`);
  }
  record({ tag, station: name, ok: false, step: failure.step, ...(rollback ? { rolledBack: rollback.ok } : {}) });
  fileTicket(deployFailureTicket({ tag, station: name, step: failure.step, evidence: outward(failure.evidence), rollback, jobs: jobsOf(tag) }));
  process.exitCode = 1;
}

/** A label from the config: the setting when it is text, else `fallback`. */
const labelSetting = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

/**
 * Files a ticket the line found, labelled for triage (or for the factory with collect.autoQueue), once: a ticket that
 * already holds its Factory-Source line, open or closed, is not filed again. Says what happened.
 */
function fileTicket(ticket: TicketDraft): void {
  const tracker = openTracker(cfg);
  const source = /^Factory-Source: (.+)$/m.exec(ticket.body)?.[1];
  const known = tracker.enabled && source ? attempt(() => tracker.findBySource(source, 'all')) : { ok: true, value: null };
  if (known.ok && known.value) return say(`${ticket.title}. Already filed as ticket ${known.value.id}.`);
  const label = dig(cfg, 'collect', 'autoQueue') ? labelSetting(dig(cfg, 'label'), 'factory') : labelSetting(dig(cfg, 'collect', 'label'), 'factory:triage');
  const filed = tracker.enabled ? attempt(() => tracker.create({ ...ticket, labels: [label] })) : { ok: false as const, err: 'the tracker is off' };
  say(`${ticket.title}. ${filed.ok ? `Filed ${filed.value?.url ?? `ticket ${filed.value?.id}`}.` : `No ticket was filed (${filed.err}):\n${ticket.body}`}`);
}

/** A release tag this factory made, or exit with why not. */
function releaseTag(tag: string | undefined): string {
  if (typeof tag !== 'string' || !parseVersion(tag, prefix) || !gitTry(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]).ok) return fail(`${tag ?? 'A tag'} is not a release tag here. Run: node factory/bin/release.mjs list`);
  return tag;
}

async function deploy(tag: string | undefined): Promise<void> {
  const staging = stationOf('staging') ?? fail('No staging station is set up: add deploy.staging to factory/factory.config.json.');
  await station(releaseTag(tag), 'staging', staging);
}

async function promote(tag: string | undefined): Promise<void> {
  const production = stationOf('production') ?? fail('No production station is set up: add deploy.production to factory/factory.config.json.');
  const released = releaseTag(tag);
  const decision = decidePromotion(released, readLog(), { staging: Boolean(dig(cfg, 'deploy', 'staging')) });
  if ('problem' in decision) return fail(decision.problem);
  await station(released, 'production', production, typeof decision.previous === 'string' ? decision.previous : null);
}

// ---------------------------------------------------------------- watching production

/** The errors the watch's source reports, each `{ key, title, body, firstSeen, files }`, files being stack frame paths. */
async function readErrors(source: ErrorSource, vars: Record<string, string>): Promise<unknown[]> {
  if (source.type === 'command') {
    const r = runCommand(source.cmd, vars);
    if (r.code !== 0) throw new Error(`"${source.cmd}" exited ${r.code}`);
    const list: unknown = JSON.parse(r.out.slice(r.out.indexOf('[')));
    if (!Array.isArray(list)) throw new TypeError(`"${source.cmd}" did not print a JSON list`);
    return list.map((e: unknown) => ({ ...(isObject(e) ? e : {}), key: `command:${dig(e, 'key')}` }));
  }
  const token = process.env.SENTRY_AUTH_TOKEN;
  if (!token) throw new Error('SENTRY_AUTH_TOKEN is not set');
  const base = (source.baseUrl || 'https://sentry.io').replace(/\/$/, '');
  const get = async (path: string): Promise<unknown> => {
    const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Sentry returned ${res.status}`);
    return res.json();
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const [org, project] = [encodeURIComponent(source.org), encodeURIComponent(source.project)];
  const query = encodeURIComponent(`is:unresolved firstSeen:>${vars.FACTORY_DEPLOYED_AT}`);
  const out = [];
  const issues = await get(`/api/0/projects/${org}/${project}/issues/?query=${query}&limit=25`);
  if (!Array.isArray(issues)) throw new TypeError('Sentry did not answer with a list of issues');
  for (const i of issues) {
    // The latest event's in-app frames say which files the error ran through.
    let files: unknown[] = [];
    try {
      const event = await get(`/api/0/organizations/${org}/issues/${encodeURIComponent(String(dig(i, 'id')))}/events/latest/`);
      files = list(dig(event, 'entries')).filter((e) => dig(e, 'type') === 'exception').flatMap((e) => list(dig(e, 'data', 'values')))
        .flatMap((v) => list(dig(v, 'stacktrace', 'frames'))).filter((f) => dig(f, 'inApp') !== false).map((f) => dig(f, 'filename') ?? dig(f, 'absPath')).filter(Boolean);
    } catch { /* without the frames the ticket names every job of the release */ }
    out.push({ key: `sentry:${dig(i, 'id')}`, title: dig(i, 'title'), firstSeen: dig(i, 'firstSeen'), files,
      body: [`- **Events:** ${dig(i, 'count')}`, `- **Users affected:** ${dig(i, 'userCount')}`, `- **Where:** ${dig(i, 'culprit') || 'unknown'}`, `- **First seen:** ${dig(i, 'firstSeen')}`, `- **Link:** ${dig(i, 'permalink')}`].join('\n') });
  }
  return out;
}

/** Watches the release production runs: health checks and new errors each round, for the configured minutes. */
async function watch(given: string | undefined, flags: Flags): Promise<void> {
  const w = watchOf() ?? fail('Nothing to watch with: add deploy.production.watch to factory/factory.config.json.');
  const tag = releaseTag(given);
  const log = readLog();
  if (lastDeployed(log, 'production') !== tag) fail(`${tag} is not what production runs (${lastDeployed(log, 'production') ?? 'nothing yet'}).`);
  const entries: unknown[] = Array.isArray(log) ? log : [];
  const deployedAt = String(dig([...entries].reverse().find((e) => dig(e, 'station') === 'production' && dig(e, 'tag') === tag && dig(e, 'ok') === true), 'at'));
  const ids = jobsOf(tag);
  const jobs = listJobs().filter((j) => { const id = dig(j, 'id'); return typeof id === 'string' && ids.includes(id); });
  const vars = { FACTORY_RELEASE_TAG: tag, FACTORY_DEPLOY_STATION: 'production', FACTORY_DEPLOYED_AT: deployedAt };
  const seen = new Set<string>();
  const failedHealth = new Set<string>();
  const end = Date.now() + (w.minutes ?? 30) * 60_000;
  let rounds = 0;
  do {
    rounds += 1;
    for (const [i, check] of (w.health ?? []).entries()) {
      const name = check.name ?? String(i + 1);
      const result = await smoke({ ...check, attempts: 1 }, vars);
      if (result.ok || failedHealth.has(name)) continue;
      failedHealth.add(name);
      fileTicket(deployFailureTicket({ tag, station: 'production', step: `watch health check ${name}`, evidence: outward(result.out), jobs: ids, source: `watch-production-${tag}-health-${name}` }));
    }
    if (w.errors) {
      let errors: unknown[] = [];
      try { errors = await readErrors(w.errors, vars); } catch (e) { say(`Could not read the errors: ${dig(e, 'message')}`); }
      for (const error of newErrors(errors, deployedAt, seen)) {
        seen.add(error.key);
        fileTicket(watchErrorTicket({ error: { ...error, body: outward(error.body ?? '') }, tag, deployedAt, jobs: ids, suspects: suspectJobs(error.files, jobs) }));
      }
    }
    if (flags.once || Date.now() >= end) break;
    await new Promise((done) => setTimeout(done, Math.min((w.intervalSeconds ?? 60) * 1000, Math.max(0, end - Date.now()))));
  } while (Date.now() < end);
  say(`Watched ${tag} in production: ${rounds} round(s), ${seen.size} new error(s), ${failedHealth.size} failed health check(s).`);
}

function status(): void {
  const log = readLog();
  for (const name of STATIONS) if (dig(cfg, 'deploy', name)) say(`${name}: ${lastDeployed(log, name) ?? 'nothing deployed yet'}`);
  if (!dig(cfg, 'deploy')) say('No deploy stations are set up.');
}

function list(): void {
  const tags = releaseTags();
  if (!tags.length) return say('No releases yet.');
  for (const { tag, message } of tags) say(`${tag}: ${releasedJobIds([message]).size} job(s)`);
}

const [cmd = 'help', ...rest] = process.argv.slice(2);
const flags: Flags = {};
const positional: string[] = [];
for (let i = 0; i < rest.length; i++) {
  const arg = rest[i] ?? '';
  if (!arg.startsWith('--')) { positional.push(arg); continue; }
  const key = arg.slice(2);
  const next = rest[i + 1];
  if (next && !next.startsWith('--')) { flags[key] = next; i += 1; } else flags[key] = true;
}
if (cmd === 'cut') await cut(flags);
else if (cmd === 'deploy') await deploy(positional[0]);
else if (cmd === 'promote') await promote(positional[0]);
else if (cmd === 'watch') await watch(positional[0], flags);
else if (cmd === 'list') list();
else if (cmd === 'status') status();
else say('Usage: release.mjs cut [--bump major|minor|patch] [--dry-run] [--no-deploy]  |  deploy <tag>  |  promote <tag>  |  watch <tag> [--once]  |  list  |  status');
