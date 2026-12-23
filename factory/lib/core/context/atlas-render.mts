// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { scanSecrets } from '../secrets.mts';
import { byCodeUnit, countable, isCount, isPlain } from '../values.mts';
import { NAME_RUN, atlasHashes, atlasStaleness, cleanList, isClean, isReadableAtlas } from './atlas.mts';
import { byteCap } from './byte-cap.mts';
import { proseByPath, proseLines } from './prose.mts';
import type { ProseRecord } from './prose.mts';
import { lineAt } from './source-heads.mts';

const ATLAS_BYTES = 40000;
const ATLAS_BUILT = "Built by `job.mjs atlas` from the main checkout's tracked files. Each module lists its top-level names that are exported and the files that import and use them; open the file for anything else.";
const ATLAS_LEFT_OUT = 'The size cap left these out; open them in the checkout:';
const ATLAS_CHANGED = "These files are different in this job's worktree, or gone from it, so their atlas entries are left out. Open them in the worktree:";

/** A likely secret in the rendered atlas: its rule and the path of the entry it fell in (null: the renderer's own line). */
export interface AtlasSecret {
  rule: string;
  path: string | null;
}

/** What renderAtlas gives: the Markdown, or null and why. */
export interface AtlasRender {
  text: string | null;
  reason: 'off' | 'unreadable' | 'secret' | 'error' | null;
  secrets: AtlasSecret[];
  dropped: string[];
  limit: number | null;
}

/** What jobAtlas gives: renderAtlas's text and reasons, with atlasStaleness's lists. */
export interface JobAtlas {
  text: string | null;
  reason: AtlasRender['reason'] | 'absent';
  stale: string[];
  gone: string[];
  missing: string[];
  dropped: string[];
  secrets: AtlasSecret[];
  limit: number | null;
}


/** The repo atlas's size cap, cfg.atlas.maxBytes, or 40000 when that is not a whole number of 0 or more. Never throws. */
export function atlasLimit(cfg: unknown): number {
  return byteCap(cfg, 'atlas', ATLAS_BYTES).limit;
}

/**
 * One readable atlas entry (at `path`) and its module prose record (or none) as the renderer shows it: `{ path, other,
 * lines }`, other true for an "Other files" line, which an entry that is not a source has only when it has no record.
 */
function atlasBlock(path: string, entry: Readonly<Record<string, unknown>>, record: ProseRecord | undefined): { path: string; other: boolean; lines: string[] } {
  const prose = proseLines(record, entry.sha256);
  const rules = cleanList(entry.withheld);
  if (rules.length) return { path, other: false, lines: [`## ${path}`, '', `The secrets scan withheld this file's text (${rules.join(', ')}).`, ...prose] };
  const { names } = entry;
  if (!Array.isArray(names)) {
    const { bytes } = entry;
    const sized = isCount(bytes);
    if (!record) return { path, other: true, lines: [`- ${path}${sized ? ` (${bytes} bytes)` : ''}`] };
    return { path, other: false, lines: [`## ${path}`, '', ...(sized ? [`Size: ${bytes} bytes.`] : []), ...prose] };
  }
  const lines = [`## ${path}`, ''];
  const purpose = typeof entry.purpose === 'string' ? entry.purpose.replace(/\s+/g, ' ').trim() : '';
  if (purpose) lines.push(purpose);
  lines.push(...prose);
  const listed: unknown[] = names;
  const shown = listed.filter(isPlain).filter((n) => typeof n.name === 'string' && NAME_RUN.test(n.name) && n.exported === true);
  for (const n of shown) {
    const at = countable(n.line) ? ` (line ${n.line})` : '';
    const callers = cleanList(n.callers);
    const more = callers.length > 5 ? `, and ${callers.length - 5} more` : '';
    lines.push(`- \`${n.name}\`${at}: ${callers.length ? callers.slice(0, 5).join(', ') + more : 'no callers found'}`);
  }
  if (!shown.length) lines.push('No exported names.');
  return { path, other: false, lines };
}

/**
 * The repo atlas as Markdown, capped by cfg.atlas.maxBytes: the header, then each entry in render order (the
 * readable entries, or `options.paths` when it is an array) kept greedily while the header and kept entries fit.
 * options.changed, when an array, names paths whose entries are left out even when options.paths names them, listed by path under "Changed since the atlas was built"; that list, like "Not in the atlas", is not counted against the cap.
 * options.prose, when an array, holds module prose records, each read in its own try (a record whose read throws is
 * skipped): the first record per path that passes the record check is shown with its entry, as current text when
 * atlasProseState gives current and as the other-version line otherwise, and an entry that is not a source with such
 * a record gets a full block. Prose counts against the cap as part of its entry's block.
 * Returns `{ text, reason, secrets, dropped, limit }`: text null with reason 'off' (a cap of 0), 'unreadable',
 * 'secret' (secrets `[{ rule, path }]`, never the text) or 'error'. Pure; never throws.
 */
export function renderAtlas(atlas: unknown, cfg: unknown = DEFAULT_CONFIG, options?: unknown): AtlasRender {
  try {
    const cap = byteCap(cfg, 'atlas', ATLAS_BYTES);
    const { limit } = cap;
    const result = (text: string | null, reason: AtlasRender['reason'], secrets: AtlasSecret[] = [], dropped: string[] = []): AtlasRender => ({ text, reason, secrets, dropped, limit });
    if (limit === 0) return result(null, 'off');
    if (!isReadableAtlas(atlas)) return result(null, 'unreadable');
    const byPath = new Map<string, Record<string, unknown>>();
    for (const e of atlas.entries) {
      if (!isPlain(e)) continue;
      const { path } = e;
      if (isClean(path) && !byPath.has(path)) byPath.set(path, e);
    }
    const wanted = isPlain(options) && Array.isArray(options.paths) ? cleanList(options.paths) : null;
    const changed = isPlain(options) ? cleanList(options.changed) : [];
    const leftOut = new Set(changed);
    // The paths of the entries shown, in render order.
    const order = (wanted ? wanted.filter((p) => byPath.has(p)) : [...byPath.keys()]).filter((p) => !leftOut.has(p));
    const unknown = wanted ? wanted.filter((p) => !byPath.has(p) && !leftOut.has(p)) : [];
    const prose = proseByPath(options);

    // Each line with the path of the entry it belongs to (null: the renderer's own line), for the secrets report.
    const own = (text: string, path: string | null = null): { text: string; path: string | null } => ({ text, path });
    const header = ['# Repo atlas', '', ATLAS_BUILT, '', cap.line];
    const size = (lines: readonly string[]): number => Buffer.byteLength(lines.join('\n'), 'utf8');
    let total = size(header);
    const kept: ReturnType<typeof atlasBlock>[] = [];
    const dropped: string[] = [];
    for (const block of order.map((p) => atlasBlock(p, byPath.get(p) ?? {}, prose.get(p)))) {
      const bytes = size(block.lines);
      if (total + bytes <= limit) { total += bytes; kept.push(block); } else dropped.push(block.path);
    }
    const lines = header.map((t) => own(t));
    if (!order.length) lines.push(own(''), own('No entries.'));
    for (const b of kept.filter((k) => !k.other)) lines.push(own(''), ...b.lines.map((t) => own(t, b.path)));
    const section = (title: string, items: ReturnType<typeof own>[]): void => {
      if (items.length) lines.push(own(''), own(`## ${title}`), own(''), ...items);
    };
    section('Other files', kept.filter((k) => k.other).map((b) => own(lineAt(b.lines, 0), b.path)));
    section('Not in the atlas', unknown.map((p) => own(`- ${p}`)));
    section('Changed since the atlas was built', changed.length ? [own(ATLAS_CHANGED), own(''), ...changed.map((p) => own(`- ${p}`, p))] : []);
    section('Left out', dropped.length ? [own(ATLAS_LEFT_OUT), own(''), ...dropped.map((p) => own(`- ${p}`, p))] : []);
    const text = `${lines.map((l) => l.text).join('\n')}\n`;
    const secrets: AtlasSecret[] = [];
    const seen = new Set<string>();
    for (const hit of scanSecrets(text)) {
      // A hit is on one of the lines: the text's last line, after the final line break, is empty.
      const path = lines[(hit.line ?? 0) - 1]?.path ?? null;
      const key = `${hit.rule}\0${path ?? ''}`;
      if (!seen.has(key)) { seen.add(key); secrets.push({ rule: hit.rule, path }); }
    }
    return secrets.length ? result(null, 'secret', secrets, dropped) : result(text, null, [], dropped);
  } catch {
    return { text: null, reason: 'error', secrets: [], dropped: [], limit: null };
  }
}

/**
 * The repo atlas as a job's atlas.md: `stored` (readAtlas()'s value: undefined when there is no .factory/atlas.json)
 * checked against `current` `[{ path, sha256 }]`, the job worktree's modules hashed with atlasHash. Only a stored
 * entry whose sha256 is the worktree file's is shown; stale and gone paths are listed under "Changed since the atlas
 * was built", missing ones under "Not in the atlas". Returns `{ text, reason, stale, gone, missing, dropped, secrets,
 * limit }`: atlasStaleness's lists and renderAtlas's text, reason, dropped, secrets and limit; text null with reason
 * 'off' (a cap of 0, decided first), 'absent' (stored undefined), 'error' (either argument cannot be copied with
 * structuredClone, or current is not an array), 'unreadable', 'secret' or renderAtlas's 'error'. Both arguments
 * are read once, through structuredClone, and every later step reads the copies. `prose`, module prose records, is
 * copied once with structuredClone in its own try and passed to renderAtlas; one that cannot be copied gives no prose,
 * never 'error'. Pure; never throws.
 */
export function jobAtlas(stored: unknown, current: unknown, cfg: unknown = DEFAULT_CONFIG, prose: unknown = null): JobAtlas {
  const nothing = (reason: JobAtlas['reason'], limit: number | null): JobAtlas => ({ text: null, reason, stale: [], gone: [], missing: [], dropped: [], secrets: [], limit });
  try {
    const limit = atlasLimit(cfg);
    if (limit === 0) return nothing('off', 0);
    if (stored === undefined) return nothing('absent', limit);
    let atlas: unknown;
    let items: unknown;
    try {
      atlas = structuredClone(stored);
      items = structuredClone(current);
    } catch {
      return nothing('error', null);
    }
    if (!isReadableAtlas(atlas)) return nothing('unreadable', limit);
    if (!Array.isArray(items)) return nothing('error', null);
    let records: unknown = null;
    try { records = structuredClone(prose); } catch { /* no prose */ }
    const { stale, gone, missing } = atlasStaleness(atlas, items);
    const was = atlasHashes(atlas.entries);
    const now = atlasHashes(items);
    const isCurrent = (p: string): boolean => now.has(p) && was.get(p) === now.get(p);
    const entries = atlas.entries.filter((e) => isPlain(e) && typeof e.path === 'string' && isCurrent(e.path) && e.sha256 === now.get(e.path));
    const paths = [...[...now.keys()].filter(isCurrent).sort(byCodeUnit), ...missing];
    const shown = renderAtlas({ version: atlas.version, entries }, cfg, { paths, changed: [...stale, ...gone].sort(byCodeUnit), prose: records });
    return { text: shown.text, reason: shown.reason, stale, gone, missing, dropped: shown.dropped, secrets: shown.secrets, limit: shown.limit };
  } catch {
    return nothing('error', null);
  }
}

/**
 * The line a job's report prints for a jobAtlas result: '' when it has text, or for 'off' and 'absent'; else why
 * atlas.md is not written. A secret is named by rule and path, never quoted: a path the secrets scan flags is not
 * printed. Never throws.
 */
export function jobAtlasNote(result: unknown): string {
  const why = (text: string): string => `atlas.md not written: ${text}.`;
  const unchecked = why('the atlas could not be checked against the worktree');
  try {
    if (!isPlain(result)) return unchecked;
    if (typeof result.text === 'string' || result.reason === 'off' || result.reason === 'absent') return '';
    if (result.reason === 'unreadable') return why('.factory/atlas.json could not be read. Run job.mjs atlas --full to rebuild it');
    if (result.reason !== 'secret') return unchecked;
    const phrase = ({ rule, path }: Record<string, unknown>): string => {
      if (typeof path !== 'string') return `${rule} in a path the atlas lists`;
      return scanSecrets(path).length ? `${rule} in a path that looks like a secret` : `${rule} in ${path}`;
    };
    const hits: unknown[] = Array.isArray(result.secrets) ? result.secrets : [];
    const phrases = [...new Set(hits.filter(isPlain).filter((h) => typeof h.rule === 'string').map(phrase))];
    if (!phrases.length) return why('the secrets scan found a likely secret');
    const more = phrases.length > 5 ? `, and ${phrases.length - 5} more` : '';
    return why(`the secrets scan found ${phrases.slice(0, 5).join(', ')}${more}`);
  } catch {
    return unchecked;
  }
}
