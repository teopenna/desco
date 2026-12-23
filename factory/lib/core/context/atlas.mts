// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { posix } from 'node:path';
import { sha256 } from '../base.mts';
import { DEFAULT_CONFIG } from '../config/index.mts';
import { matchesAny } from '../paths.mts';
import { scanSecrets } from '../secrets.mts';
import { SOURCE_EXTENSIONS } from '../spec/index.mts';
import { byCodeUnit, countable, isCount, isPlain, stringList } from '../values.mts';
import { TOKEN_RUN } from '../markdown.mts';
import { LINE_MAX } from './pack.mts';
import { IDENT, afterSingleDot, headOf, lineAt } from './source-heads.mts';

// ---------------------------------------------------------------- repo atlas (#319)

// Any change that makes the same bytes give a different entry (a parser, the secrets rules) bumps the version: refreshAtlas reuses entries by hash, and a reader treats any other version as unreadable.
const ATLAS_VERSION = 1;
// Never modules, whatever the config says: the factory's own state and the job folders.
export const ATLAS_SKIPPED = ['.factory/', 'factory/jobs/'];
// A relative specifier in quotes: the quote, `./` or `../` and anything but a quote, then the same quote.
export const SPECIFIER = /(['"`])(\.{1,2}\/[^'"`]*)\1/g;
const EXPORT_HEAD = /^export[ \t]/;
const EXPORT_ANY = /^export[ \t{]/;
const EXPORT_LIST = /^export[ \t]*\{/;
const SENTENCE_END = /[.!?](?=\s|$)/;
export const NAME_RUN = /^[A-Za-z0-9_$]+$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;
export const UTF8 = new TextDecoder('utf-8');

/** One column-0 name of an atlas module: its 1-based line, whether it is exported, and the files that use it (exported names only). */
export interface AtlasName {
  name: string;
  line: number;
  exported: boolean;
  callers: string[];
}

/**
 * One module of the repo atlas: its hash and size, and for a JavaScript or TypeScript source either its purpose and
 * names, or the secrets rules that withheld them; all three null for any other file.
 */
export interface AtlasEntry {
  path: string;
  sha256: string;
  bytes: number;
  purpose: string | null;
  names: AtlasName[] | null;
  withheld: string[] | null;
}

/** The repo atlas as buildAtlas and refreshAtlas give it. */
export interface Atlas {
  version: number;
  entries: AtlasEntry[];
}

/** A stored atlas a reader can read: version 1 with an entries array, whose entries are not yet checked. */
interface StoredAtlas {
  version: number;
  entries: unknown[];
}

/** A file whose atlas text the secrets scan withheld, and the rules that matched. */
export interface AtlasWithheld {
  path: string;
  rules: string[];
}

/** What buildAtlas gives: the atlas and its JSON text, or nulls with reason 'error'. */
export interface AtlasBuild {
  atlas: Atlas | null;
  text: string | null;
  withheld: AtlasWithheld[];
  reason: 'error' | null;
}

/** What refreshAtlas gives: buildAtlas's result, how it was made, and the counts. */
export interface AtlasRefresh extends AtlasBuild {
  mode: 'incremental' | 'full';
  why: 'no-atlas' | 'unreadable' | 'error' | null;
  reused: number;
  rebuilt: number;
  dropped: number;
  relinked: number;
}

/** How a stored atlas compares with the current hashes, as atlasStaleness gives it. */
export interface AtlasStaleness {
  readable: boolean;
  stale: string[];
  missing: string[];
  gone: string[];
}

/** A source decoded for the caller linker: its path and lines. */
type DecodedSource = readonly [string, readonly string[]];

export const isSourcePath = (path: string): boolean => SOURCE_EXTENSIONS.some((e) => path.endsWith(e));
/** A non-empty string with no control character (code points 0 to 31 and 127). */
export const isClean = (s: unknown): s is string => typeof s === 'string' && s !== '' && ![...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
export const isReadableAtlas = (atlas: unknown): atlas is StoredAtlas => isPlain(atlas) && atlas.version === ATLAS_VERSION && Array.isArray(atlas.entries);
/** The clean strings of `list`, in the order given, each once; [] for anything but an array. */
export const cleanList = (list: unknown): string[] => (Array.isArray(list) ? [...new Set(list.filter(isClean))] : []);

/** The bytes with each CR LF pair folded to LF, as a new array; nothing is decoded. */
export function foldCrlf(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let n = 0;
  bytes.forEach((b, i) => {
    if (b !== 13 || bytes[i + 1] !== 10) out[n++] = b;
  });
  return out.subarray(0, n);
}

/** The slop section atlasModulePaths and gardenerProposals read: cfg.slop when it is a plain object, else DEFAULT_CONFIG's. */
export const slopOf = (cfg: unknown): { testPaths?: unknown; generated?: unknown } => (isPlain(cfg) && isPlain(cfg.slop) ? cfg.slop : DEFAULT_CONFIG.slop);

/**
 * The tracked paths that are modules of the repo atlas: each string path once, sorted by code unit, minus `.factory/`,
 * `factory/jobs/` and the paths matching cfg.slop.generated or cfg.slop.testPaths (DEFAULT_CONFIG's when cfg or
 * cfg.slop is not a plain object). Never throws.
 */
export function atlasModulePaths(files: unknown, cfg: unknown): string[] {
  if (!Array.isArray(files)) return [];
  const slop = slopOf(cfg);
  const skipped = [...stringList(slop.testPaths), ...stringList(slop.generated)];
  const kept = new Set(stringList(files).filter((p) => !ATLAS_SKIPPED.some((s) => p.startsWith(s)) && !matchesAny(p, skipped)));
  return [...kept].sort(byCodeUnit);
}

/** The lower-case hex sha256 of a Uint8Array after each CR LF becomes LF; null for anything else. Never throws. */
export function atlasHash(bytes: unknown): string | null {
  return bytes instanceof Uint8Array ? sha256(foldCrlf(bytes)) : null;
}

/** The first sentence of the comment a source opens with (after a `#!` line and blank lines), or null. */
function atlasPurpose(lines: readonly string[]): string | null {
  let i = lines[0]?.startsWith('#!') ? 1 : 0;
  while (i < lines.length && !lineAt(lines, i).trim()) i++;
  if (i >= lines.length) return null;
  const first = lineAt(lines, i).replace(/^\s*/, '');
  const pieces: string[] = [];
  if (first.startsWith('//')) {
    for (; i < lines.length; i++) {
      const line = lineAt(lines, i).replace(/^\s*/, '');
      if (!line.startsWith('//')) break;
      pieces.push(line.replace(/^\/+/, ''));
    }
  } else if (first.startsWith('/*')) {
    let rest = first.slice(2);
    while (!rest.includes('*/')) {
      pieces.push(rest);
      if (++i >= lines.length) return null;
      rest = lineAt(lines, i);
    }
    pieces.push(rest.slice(0, rest.indexOf('*/')));
    pieces.forEach((piece, k) => { pieces[k] = piece.replace(/^\s*\**/, ''); });
  } else return null;
  const text = pieces.join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const end = SENTENCE_END.exec(text);
  const sentence = end ? text.slice(0, end.index + 1) : text;
  return sentence.length > LINE_MAX ? `${sentence.slice(0, LINE_MAX)} ...` : sentence;
}

/**
 * The local names a source's export lists name. A list opens at a column-0 `export {` and runs to the first `}` after
 * it, or to the end of the file; the next one can open only on a later line, so the scan reads each line once.
 */
function exportListNames(lines: readonly string[]): Set<string> {
  const listed = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const open = lineAt(lines, i).match(EXPORT_LIST);
    if (!open) continue;
    const parts: string[] = [];
    let rest = lineAt(lines, i).slice(open[0].length);
    while (!rest.includes('}') && i + 1 < lines.length) {
      parts.push(rest);
      rest = lineAt(lines, ++i);
    }
    parts.push(rest.includes('}') ? rest.slice(0, rest.indexOf('}')) : rest);
    for (const item of parts.join('\n').split(',')) {
      const id = item.trim().match(IDENT);
      if (id) listed.add(id[0]);
    }
  }
  return listed;
}

/** A JavaScript or TypeScript source's column-0 names, each once at its first head, with its exported flag. */
function atlasNames(lines: readonly string[]): AtlasName[] {
  const listed = exportListNames(lines);
  const esm = lines.some((l) => EXPORT_ANY.test(l));
  const names = new Map<string, AtlasName>();
  lines.forEach((line, index) => {
    const head = headOf(line);
    if (head?.kind !== 'name' || names.has(head.name)) return;
    const exported = !esm || EXPORT_HEAD.test(line) || listed.has(head.name);
    names.set(head.name, { name: head.name, line: index + 1, exported, callers: [] });
  });
  return [...names.values()];
}

/** What one source uses for the caller rule: its whole tokens (not after a single `.`, not its own head) and the paths its relative specifiers resolve to. */
function atlasUses(path: string, lines: readonly string[]): { tokens: Set<string>; resolved: Set<string> } {
  const tokens = new Set<string>();
  const specifiers = new Set<string>();
  for (const line of lines) {
    const head = headOf(line);
    for (const m of line.matchAll(TOKEN_RUN)) {
      if (!afterSingleDot(line, m.index) && !(head?.kind === 'name' && head.name === m[0])) tokens.add(m[0]);
    }
    // Group 2 takes part in every match.
    for (const [, , specifier] of line.matchAll(SPECIFIER)) if (specifier !== undefined) specifiers.add(specifier);
  }
  const resolved = new Set<string>();
  for (const s of specifiers) {
    const r = resolveSpecifier(path, s);
    if (r !== null) resolved.add(r);
  }
  return { tokens, resolved };
}

/** The repository path the relative specifier `s` of the file at `path` names, or null when it leaves the repository. */
export function resolveSpecifier(path: string, s: string): string | null {
  const r = posix.normalize(posix.join(posix.dirname(path), s)).replace(/\/$/, '');
  return r && r !== '.' && r !== '..' && !r.startsWith('../') ? r : null;
}

/** The modules a resolved specifier `r` names: `r` itself, `r` with a source extension, or `r/index` with one. */
export const specifierTargets = (r: string, modules: { has(path: string): boolean }): string[] => [r, ...SOURCE_EXTENSIONS.map((e) => r + e), ...SOURCE_EXTENSIONS.map((e) => `${r}/index${e}`)].filter((p) => modules.has(p));

/** Each source's bytes by path (`[{ path, bytes }]`, bytes a Uint8Array), the first source per path; others are skipped. */
export function atlasSourceBytes(sources: unknown): Map<string, Uint8Array> {
  const bytesOf = new Map<string, Uint8Array>();
  for (const s of Array.isArray(sources) ? sources : []) {
    if (isPlain(s) && typeof s.path === 'string' && s.bytes instanceof Uint8Array && !bytesOf.has(s.path)) bytesOf.set(s.path, s.bytes);
  }
  return bytesOf;
}

/**
 * One module's atlas entry from its CR LF-folded bytes and their hash: `{ entry }`, plus the decoded `lines` when the
 * file is read (a JavaScript or TypeScript source the secrets scan did not withhold), for the caller linker.
 */
function atlasEntry(path: string, folded: Uint8Array, hash: string): { entry: AtlasEntry; lines?: string[] } {
  const entry: AtlasEntry = { path, sha256: hash, bytes: folded.length, purpose: null, names: null, withheld: null };
  if (!isSourcePath(path)) return { entry };
  const lines = UTF8.decode(folded).split('\n');
  const purpose = atlasPurpose(lines);
  const names = atlasNames(lines);
  const rules = [...new Set(scanSecrets([purpose ?? '', ...names.map((n) => n.name)].join('\n')).map((h) => h.rule))].sort(byCodeUnit);
  if (rules.length) return { entry: { ...entry, withheld: rules } };
  return { entry: { ...entry, purpose, names }, lines };
}

/**
 * Pushes each `[path, lines]` of `sources`, in the order given, onto the callers of the exported names it uses in the
 * modules its specifiers resolve to. `read` maps every read module's path to its names, which are changed in place.
 */
function linkAtlasCallers(sources: Iterable<DecodedSource>, read: ReadonlyMap<string, AtlasName[]>): void {
  for (const [path, lines] of sources) {
    const { tokens, resolved } = atlasUses(path, lines);
    const targets = new Set([...resolved].flatMap((r) => specifierTargets(r, read)));
    targets.delete(path);
    for (const target of targets) {
      for (const n of read.get(target) ?? []) if (n.exported && tokens.has(n.name)) n.callers.push(path);
    }
  }
}

/** The read modules among `entries`, each path to its names: an entry is read exactly when it has a names array. */
const atlasRead = (entries: readonly AtlasEntry[]): Map<string, AtlasName[]> => new Map(entries.flatMap((e) => (Array.isArray(e.names) ? [[e.path, e.names] as const] : [])));

/** The `{ atlas, text, withheld, reason }` both builders return for `entries` in path order. */
function atlasResult(entries: AtlasEntry[]): AtlasBuild {
  const atlas = { version: ATLAS_VERSION, entries };
  const withheld = entries.flatMap((e) => (e.withheld ? [{ path: e.path, rules: e.withheld }] : []));
  return { atlas, text: `${JSON.stringify(atlas, null, 2)}\n`, withheld, reason: null };
}

const atlasError = (): AtlasBuild => ({ atlas: null, text: null, withheld: [], reason: 'error' });

/**
 * The repo atlas of `input` `{ files, sources }` (sources `[{ path, bytes }]`, bytes a Uint8Array): one entry per path
 * atlasModulePaths picks that has a source, with its hash and size, and for JavaScript and TypeScript its purpose and
 * column-0 names, each exported name with the files that use it and import its module. A file whose atlas text holds
 * a likely secret keeps only the rule names. Returns `{ atlas, text, withheld, reason }`; reason is null, or 'error'
 * with atlas and text null. Pure; never throws; the same input gives the same text.
 */
export function buildAtlas(input: unknown, cfg: unknown): AtlasBuild {
  try {
    const fields = isPlain(input) ? input : {};
    const bytesOf = atlasSourceBytes(fields.sources);
    const lines = new Map<string, string[]>();
    const entries = atlasModulePaths(fields.files, cfg).flatMap((path) => {
      const bytes = bytesOf.get(path);
      if (!bytes) return [];
      const folded = foldCrlf(bytes);
      const built = atlasEntry(path, folded, sha256(folded));
      if (built.lines) lines.set(path, built.lines);
      return [built.entry];
    });
    // Callers: each file that is read (path order) against the modules its specifiers resolve to.
    linkAtlasCallers(lines, atlasRead(entries));
    return atlasResult(entries);
  } catch {
    return atlasError();
  }
}

/** True when every index of `list` holds an item `ok` accepts; holes fail. */
const allOf = (list: readonly unknown[], ok: (item: unknown) => boolean): boolean => {
  for (let i = 0; i < list.length; i++) if (!ok(list[i])) return false;
  return true;
};
const isAtlasName = (n: unknown): n is AtlasName => isPlain(n) && typeof n.name === 'string' && NAME_RUN.test(n.name) && countable(n.line)
  && typeof n.exported === 'boolean' && Array.isArray(n.callers) && allOf(n.callers, isClean) && (n.exported || n.callers.length === 0);

/**
 * Whether a stored atlas entry has the shape buildAtlas gives: a clean path, 64 lower-case hex digits, a safe size of
 * 0 or more; for a path that is not a source, purpose, names and withheld all null; for a source, either a non-empty
 * list of clean rule names with purpose and names null, or withheld null, purpose null or a string, and well-formed names.
 */
function atlasEntryValid(e: unknown): e is AtlasEntry {
  if (!isPlain(e) || !isClean(e.path) || typeof e.sha256 !== 'string' || !SHA256_HEX.test(e.sha256) || !isCount(e.bytes)) return false;
  if (!isSourcePath(e.path)) return e.purpose === null && e.names === null && e.withheld === null;
  if (e.withheld !== null) return Array.isArray(e.withheld) && e.withheld.length > 0 && allOf(e.withheld, isClean) && e.purpose === null && e.names === null;
  return (e.purpose === null || typeof e.purpose === 'string') && Array.isArray(e.names) && allOf(e.names, isAtlasName);
}

/** A copy of a stored entry that passed atlasEntryValid, field by field in buildAtlas's key order. */
const copyAtlasEntry = (e: AtlasEntry): AtlasEntry => ({
  path: e.path, sha256: e.sha256, bytes: e.bytes, purpose: e.purpose,
  names: e.names && e.names.map((n) => ({ name: n.name, line: n.line, exported: n.exported, callers: [...n.callers] })),
  withheld: e.withheld && [...e.withheld],
});

/** A Uint8Array read as Latin-1: one code unit per byte, so every byte of 128 or more is a boundary of an ASCII run. */
export const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');

/** Whether a maximal run of `A-Za-z0-9_$` in `bytes`, read as Latin-1, is in `names`. */
function holdsRun(bytes: Uint8Array, names: ReadonlySet<string>): boolean {
  for (const m of latin1(bytes).matchAll(TOKEN_RUN)) if (names.has(m[0])) return true;
  return false;
}

/**
 * The repo atlas of `input` (as buildAtlas takes it) refreshed from `previous`, the stored atlas: byte for byte what
 * buildAtlas(input, cfg) gives when `previous` came from buildAtlas. Returns buildAtlas's `{ atlas, text, withheld,
 * reason }` plus `mode` ('incremental' or 'full'), `why` (null when incremental; 'no-atlas' for an undefined
 * `previous`, 'unreadable' for one that is not version 1 with an entries array; 'error' only when this function caught
 * a throw) and the counts: `reused` entries copied without decoding their bytes (same path and hash as the current
 * bytes, in a stored entry that passes atlasEntryValid; the first plain-object entry per path is the one checked),
 * `rebuilt` entries built from bytes, `dropped` stored paths the result does not hold, and `relinked` unchanged
 * sources decoded only to relink their callers. Callers: a rebuilt module starts each name it still exports with
 * its old callers; then every list loses the paths not read, the relink set (rebuilt read sources plus the
 * unchanged read sources with a run equal to a newly exported name) and its own path; the relink set is linked
 * again, and every list ends sorted by code unit, each path once. Pure: changes neither argument; never throws.
 */
export function refreshAtlas(previous: unknown, input: unknown, cfg: unknown): AtlasRefresh {
  const counted = (result: AtlasBuild, mode: AtlasRefresh['mode'], why: AtlasRefresh['why'], reused: number, rebuilt: number, dropped: number, relinked: number): AtlasRefresh => ({ ...result, mode, why, reused, rebuilt, dropped, relinked });
  try {
    if (previous === undefined || !isReadableAtlas(previous)) {
      const built = buildAtlas(input, cfg);
      return counted(built, 'full', previous === undefined ? 'no-atlas' : 'unreadable', 0, built.atlas ? built.atlas.entries.length : 0, 0, 0);
    }
    const fields = isPlain(input) ? input : {};
    const bytesOf = atlasSourceBytes(fields.sources);
    // Each stored path's first plain-object entry, or null when that entry fails the shape check.
    const stored = new Map<string, AtlasEntry | null>();
    for (const e of previous.entries) {
      if (isPlain(e) && typeof e.path === 'string' && e.path && !stored.has(e.path)) stored.set(e.path, atlasEntryValid(e) ? e : null);
    }
    const entries: AtlasEntry[] = [];
    const relink = new Map<string, readonly string[]>();
    const gained = new Set<string>();
    let reused = 0;
    for (const path of atlasModulePaths(fields.files, cfg)) {
      const bytes = bytesOf.get(path);
      if (!bytes) continue;
      const folded = foldCrlf(bytes);
      const hash = sha256(folded);
      const old = stored.get(path);
      if (old && old.sha256 === hash) {
        entries.push(copyAtlasEntry(old));
        reused++;
        continue;
      }
      const built = atlasEntry(path, folded, hash);
      entries.push(built.entry);
      if (!built.lines) continue;
      relink.set(path, built.lines);
      const oldCallers = new Map((old?.names ?? []).filter((n) => n.exported).map((n) => [n.name, n.callers]));
      // A read source's entry always has its names.
      for (const n of (built.entry.names ?? []).filter((x) => x.exported)) {
        const callers = oldCallers.get(n.name);
        if (callers) n.callers = [...callers];
        else gained.add(n.name);
      }
    }
    const read = atlasRead(entries);
    let relinked = 0;
    if (gained.size) {
      for (const path of read.keys()) {
        const bytes = bytesOf.get(path);
        if (relink.has(path) || !bytes || !holdsRun(bytes, gained)) continue;
        relink.set(path, UTF8.decode(foldCrlf(bytes)).split('\n'));
        relinked++;
      }
    }
    const lists = entries.flatMap((e) => (e.names ?? []).map((n) => [e.path, n] as const));
    for (const [path, n] of lists) n.callers = n.exported ? n.callers.filter((c) => read.has(c) && !relink.has(c) && c !== path) : [];
    linkAtlasCallers([...relink].sort(([a], [b]) => byCodeUnit(a, b)), read);
    for (const [, n] of lists) n.callers = [...new Set(n.callers)].sort(byCodeUnit);
    const kept = new Set(entries.map((e) => e.path));
    const dropped = [...stored.keys()].filter((p) => !kept.has(p)).length;
    return counted(atlasResult(entries), 'incremental', null, reused, entries.length - reused, dropped, relinked);
  } catch {
    return counted(atlasError(), 'full', 'error', 0, 0, 0, 0);
  }
}

/** Each counted item's path and sha256 (a plain object, non-empty string path, 64 lower-case hex digits), first wins. */
export function atlasHashes(items: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of Array.isArray(items) ? items : []) {
    if (!isPlain(item) || typeof item.path !== 'string' || !item.path || typeof item.sha256 !== 'string' || !SHA256_HEX.test(item.sha256)) continue;
    if (!out.has(item.path)) out.set(item.path, item.sha256);
  }
  return out;
}

/**
 * How a stored atlas compares with `current` `[{ path, sha256 }]`: `{ readable, stale, missing, gone }`, each list
 * sorted by code unit. An unreadable atlas (not version 1 with an entries array) is read as empty. Never throws.
 */
export function atlasStaleness(stored: unknown, current: unknown): AtlasStaleness {
  try {
    const readable = isReadableAtlas(stored);
    const was = atlasHashes(readable ? stored.entries : []);
    const now = atlasHashes(current);
    const paths = (map: ReadonlyMap<string, string>, keep: (path: string) => boolean): string[] => [...map.keys()].filter(keep).sort(byCodeUnit);
    return {
      readable,
      stale: paths(now, (p) => was.has(p) && was.get(p) !== now.get(p)),
      missing: paths(now, (p) => !was.has(p)),
      gone: paths(was, (p) => !now.has(p)),
    };
  } catch {
    return { readable: false, stale: [], missing: [], gone: [] };
  }
}
