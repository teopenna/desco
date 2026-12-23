#!/usr/bin/env node
// Forward pressure: turns signals from production and from people into tracker tickets, so the
// factory finds its own work. Sources are configured under `collect.sources`:
//
//   { "type": "sentry", "org": "acme", "project": "web", "query": "is:unresolved", "minEvents": 5 }
//       needs SENTRY_AUTH_TOKEN in the environment; "baseUrl" is optional for self-hosted Sentry
//   { "type": "inbox", "dir": "factory/inbox" }
//       every .md file becomes an issue (first line is the title), then moves to <dir>/done
//   { "type": "command", "name": "posthog", "cmd": "node scripts/posthog-errors.mjs" }
//       any command that prints a JSON array of { "key", "title", "body" }
//   { "type": "ratchet", "name": "strict-null-checks", "listFile": "lint-exceptions.txt", "check": "npm run lint:strict" }
//       migrating to a stricter check one file at a time: each run takes the first path off the
//       exception list and files one ticket for it, and files nothing while one is still open
//   { "type": "gardener", "keep": ["factory/bin/**", "factory/lib/**", "factory/dashboard/**"] }
//       proposes deleting dead code: a file nothing imports or names, or the unused top-level names of
//       one file; one ticket at a time, and never again once its ticket is closed
//
// A problem that is reported again after its ticket was closed reopens that ticket.
//
// New issues get the `collect.label` label (default factory:triage) so a human decides what the
// factory builds. Set `collect.autoQueue` to true to label them for the factory straight away.
//
//   node factory/bin/collect.mjs [--dry-run]
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  gardenerPaths,
  gardenerProposals,
  hostChoice,
} from '../lib/core.mts';
import {
  ROOT,
  loadConfig,
  sh,
  trackedFileBytes,
} from '../lib/env.mts';
import { attempt, openTracker } from '../lib/hosts.mts';
import { dig, lookup } from '../lib/core/values.mts';
import type { SourceHit } from '../lib/hosts.mts';

/** One thing a source wants filed: its Factory-Source key, title and body, and what to do once it is filed. */
interface Item {
  key: string;
  title: unknown;
  body: unknown;
  recurring?: unknown;
  done?: () => void;
}

/** A source's reader: `src` is its entry in collect.sources, as written. */
type Reader = (src: unknown) => Item[] | Promise<Item[]>;

const cfg = loadConfig();
const { problems } = hostChoice(cfg);
if (problems.length) {
  console.error(`ERROR: ${problems.join(' ')}`);
  process.exit(1);
}
const tracker = openTracker(cfg);
const dryRun = process.argv.includes('--dry-run');

async function fromSentry(src: unknown): Promise<Item[]> {
  const token = process.env.SENTRY_AUTH_TOKEN;
  if (!token) throw new Error('SENTRY_AUTH_TOKEN is not set');
  const base = String(dig(src, 'baseUrl') || 'https://sentry.io').replace(/\/$/, '');
  const url = `${base}/api/0/projects/${dig(src, 'org')}/${dig(src, 'project')}/issues/?query=${encodeURIComponent(String(dig(src, 'query') || 'is:unresolved'))}&statsPeriod=${dig(src, 'statsPeriod') || '14d'}&limit=${dig(src, 'limit') || 25}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Sentry returned ${res.status}`);
  const issues: unknown = await res.json();
  if (!Array.isArray(issues)) throw new TypeError('Sentry did not answer with a list of issues');
  const minEvents = Number(dig(src, 'minEvents') || 1);
  return issues
    .filter((i: unknown) => Number(dig(i, 'count')) >= minEvents)
    .sort((a: unknown, b: unknown) => Number(dig(b, 'count')) - Number(dig(a, 'count')))
    .map((i: unknown) => ({
      key: `sentry:${dig(i, 'id')}`,
      title: `Fix: ${dig(i, 'title')}`,
      body: [`Production error reported by Sentry.`, `- **Events:** ${dig(i, 'count')}`, `- **Users affected:** ${dig(i, 'userCount')}`, `- **Level:** ${dig(i, 'level')}`, `- **Where:** ${dig(i, 'culprit') || 'unknown'}`, `- **First seen:** ${dig(i, 'firstSeen')}`, `- **Last seen:** ${dig(i, 'lastSeen')}`, `- **Link:** ${dig(i, 'permalink')}`].join('\n'),
    }));
}

function fromInbox(src: unknown): Item[] {
  const dir = resolve(ROOT, String(dig(src, 'dir') || 'factory/inbox'));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md').map((f) => {
    const text = readFileSync(join(dir, f), 'utf8').trim();
    const [first = '', ...rest] = text.split(/\r?\n/);
    return { key: `inbox:${f}`, title: first.replace(/^#+\s*/, '').trim() || f, body: rest.join('\n').trim() || '(no description)', done: () => { mkdirSync(join(dir, 'done'), { recursive: true }); renameSync(join(dir, f), join(dir, 'done', f)); } };
  });
}

function fromCommand(src: unknown): Item[] {
  const cmd = String(dig(src, 'cmd'));
  const r = sh(cmd, ROOT);
  if (r.code !== 0) throw new Error(`"${cmd}" exited ${r.code}`);
  const start = r.out.indexOf('[');
  const list: unknown = JSON.parse(r.out.slice(start));
  if (!Array.isArray(list)) throw new TypeError(`"${cmd}" did not print a JSON list`);
  return list.map((i: unknown) => ({ key: `${dig(src, 'name') || 'command'}:${dig(i, 'key')}`, title: dig(i, 'title'), body: dig(i, 'body'), recurring: dig(i, 'recurring') }));
}

function fromRatchet(src: unknown): Item[] {
  const listFile = dig(src, 'listFile');
  const name = dig(src, 'name');
  const check = dig(src, 'check');
  if (typeof listFile !== 'string') throw new Error(`Ratchet list not found: ${listFile}`);
  const file = resolve(ROOT, listFile);
  if (!existsSync(file)) throw new Error(`Ratchet list not found: ${listFile}`);
  const paths = readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const path = paths[0];
  if (path === undefined) return [];
  // One at a time: small pull requests keep human review cheap.
  if (!dryRun && find(`ratchet:${name}:`, 'open')) return [];
  return [{
    key: `ratchet:${name}:${path}`,
    recurring: false,
    title: `Ratchet ${name}: ${path}`,
    body: [`Part of the migration to a stricter check, **${name}**. ${paths.length} file(s) are still on the exception list.`, '', `1. Fix \`${path}\` so it passes${check ? ` \`${check}\`` : ' the stricter check'} with no suppressions.`, `2. Remove \`${path}\` from \`${listFile}\`.`, '3. Change nothing else. Behaviour must stay the same.'].join('\n'),
  }];
}

function withheldMessage(n: number, paths: readonly string[]): string {
  const hidden = n - paths.length;
  return [`The gardener withheld ${n} ${n === 1 ? 'proposal' : 'proposals'} whose text matched the secrets scan.`,
    ...(paths.length ? [`Paths: ${paths.join(', ')}.`] : []),
    ...(hidden ? [`${hidden} ${hidden === 1 ? 'path holds the match and is' : 'paths hold the match and are'} not shown.`] : []),
    "Add the path to the gardener's keep list, or remove the secret."].join(' ');
}

function fromGardener(src: unknown): Item[] {
  const { proposals, withheld, withheldPaths, reason } = gardenerProposals(trackedFileBytes(ROOT, gardenerPaths), cfg, src);
  if (reason) throw new Error('The gardener could not scan the repository.');
  if (withheld) errors.push({ source: 'gardener', error: withheldMessage(withheld, withheldPaths) });
  if (dryRun) return proposals;
  // An open gardener ticket holds every other proposal back, as with the ratchet.
  if (!proposals.length || find('gardener:', 'open')) return [];
  // A closed key is never filed again: pass over every proposal already filed, open or closed.
  const next = proposals.find((p) => !find(p.key));
  return next ? [next] : [];
}

const readers: Record<string, Reader> = { sentry: fromSentry, inbox: fromInbox, command: fromCommand, ratchet: fromRatchet, gardener: fromGardener };

/** The ticket already filed for this key, if any. This is what stops a source filing the same ticket twice. */
function find(key: string, state = 'all'): SourceHit | null {
  const r = attempt(() => tracker.findBySource(key, state));
  if (!r.ok) throw new Error(`Could not search existing issues: ${r.err}`);
  return r.value;
}

const collect = dig(cfg, 'collect');
const listed = dig(collect, 'sources');
const sources: unknown[] = Array.isArray(listed) ? listed : [];
const maxPerRun = Number(dig(collect, 'maxPerRun'));
const created: { key: string; title: unknown; url?: unknown; dryRun?: true }[] = [];
const reopened: { key: string; number: unknown }[] = [];
const skipped: string[] = [];
const errors: { source: unknown; error: string }[] = [];
for (const src of sources) {
  if (created.length >= maxPerRun) break;
  const type = dig(src, 'type');
  try {
    const reader = lookup(readers, type);
    if (!reader) throw new Error(`Unknown source type "${type}"`);
    for (const item of await reader(src)) {
      if (created.length >= maxPerRun) break;
      const existing = dryRun ? null : find(item.key);
      if (existing) {
        // The fix merged and the problem is still being reported: the ticket goes back in the queue.
        const recurring = item.recurring ?? (type === 'sentry' || type === 'command');
        if (!existing.open && recurring && dig(src, 'reopen') !== false) {
          tracker.reopen(typeof existing.id === 'number' ? existing.id : String(existing.id), `Still being reported after this ticket was closed.\n\n${item.body}`);
          reopened.push({ key: item.key, number: existing.id });
        } else skipped.push(item.key);
        continue;
      }
      if (dryRun) { created.push({ key: item.key, title: item.title, dryRun: true }); continue; }
      const labels = [String(dig(collect, 'label')), ...(dig(collect, 'autoQueue') ? [String(dig(cfg, 'label'))] : [])];
      for (const l of labels) tracker.ensureLabel(l);
      const body = `${item.body}\n\n---\nFiled automatically by the software factory collector.\nFactory-Source: ${item.key}`;
      const { url } = tracker.create({ title: String(item.title), body, labels });
      if (item.done) item.done();
      created.push({ key: item.key, title: item.title, url });
    }
  } catch (e) {
    errors.push({ source: type, error: String(dig(e, 'message')) });
  }
}

console.log(JSON.stringify({ sources: sources.length, created, reopened, skipped, errors }, null, 2));
if (!sources.length) console.log('No sources configured. Add them under "collect.sources" in factory/factory.config.json.');
process.exit(errors.length ? 1 : 0);
