// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { scanSecrets } from '../secrets.mts';
import { byCodeUnit, isPlain } from '../values.mts';
import { SHA256_HEX, isClean } from './atlas.mts';
import { NOTE_CONTROL, codePoints, personalData } from './notes.mts';

// ---------------------------------------------------------------- module prose (#323)

// factory/memory/atlas-prose.json: a purpose line and conventions an agent recorded for one atlas module, stamped
// with the atlasHash of the file it describes, kept beside the atlas and never inside it. job.mjs prose is the only
// writer; everything it decides is here.
const PROSE_VERSION = 1;
// Each purpose and convention is at most this many code points; a record holds at most PROSE_CONVENTIONS conventions.
const PROSE_CAP = 200;
const PROSE_CONVENTIONS = 5;

/** A module prose record as atlas-prose.json stores it and the record check accepts it. */
export interface ProseRecord {
  path: string;
  sha256: string;
  purpose: string;
  conventions: string[];
  job: string | null;
  recordedAt: string;
}

/** What readAtlasProse gives: the records, or the first problem found. */
export type ProseRead = { ok: true; modules: ProseRecord[] } | { ok: false; problem: string };

/** A module prose change: the store after it, and the record set or removed. */
export interface ProseChange {
  modules: ProseRecord[];
  record: ProseRecord;
}

// A record's keys, in the order the file writes them and the record check reads them.
const PROSE_KEYS: readonly (keyof ProseRecord)[] = ['path', 'sha256', 'purpose', 'conventions', 'job', 'recordedAt'];
const PROSE_NOT_LIST = 'The store is not a list of module prose.';
const PROSE_OTHER_VERSION = 'The recorded purpose and conventions are for another version of this file, so they are not shown.';

const noControl = (s: string): boolean => s === '' || isClean(s);
/** A repository path: no control character, no backslash, each `/`-separated segment non-empty and neither `.` nor `..`. */
const isRepoPath = (p: unknown): p is string => isClean(p) && !p.includes('\x5c') && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
const byProsePath = (a: ProseRecord, b: ProseRecord): number => byCodeUnit(a.path, b.path);

/** The problems of one purpose or convention labelled `label`: not text, empty or over the cap alone; else shape, secrets, personal data. */
function proseTextProblems(label: string, value: unknown): string[] {
  if (typeof value !== 'string') return [`${label} is not text`];
  if (!value.trim()) return [`${label} is empty`];
  const length = codePoints(value);
  if (length > PROSE_CAP) return [`${label} is ${length} characters; the cap is ${PROSE_CAP}`];
  const shape = NOTE_CONTROL.test(value) ? [`${label} holds a line break or control character`] : [];
  const rules = [...new Set(scanSecrets(value).map((h) => h.rule)), ...personalData(value)];
  return [...shape, ...rules.map((rule) => `${label}: ${rule}`)];
}

/** The record check: each problem of one record, its fields read once in the order of PROSE_KEYS. Lazy, so the reader stops at the first. */
function* proseRecordProblems(record: unknown): Generator<string, void, undefined> {
  if (!isPlain(record)) { yield 'not an object'; return; }
  const { path, sha256, purpose, conventions, job, recordedAt } = record;
  if (!isRepoPath(path)) yield 'path is not a repository path';
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) yield 'sha256 is not 64 lower-case hex digits';
  yield* proseTextProblems('purpose', purpose);
  if (!Array.isArray(conventions)) yield 'conventions is not a list';
  else {
    if (conventions.length > PROSE_CONVENTIONS) yield `there are ${conventions.length} conventions; at most ${PROSE_CONVENTIONS}`;
    for (let k = 0; k < conventions.length; k++) yield* proseTextProblems(`convention ${k + 1}`, conventions[k]);
  }
  if (job !== null && !isClean(job)) yield 'job is neither null nor text';
  if (typeof recordedAt !== 'string' || !Number.isFinite(Date.parse(recordedAt))) yield 'recordedAt is not a date';
}

/** Does a record pass the record check? */
const isProseRecord = (record: unknown): record is ProseRecord => proseRecordProblems(record).next().done === true;

/**
 * How a refusal names a path: the path itself when it has no control character, the secrets scan finds nothing in it
 * and it is at most 200 code points, else the words "the path given". Never throws.
 */
export function prosePathShown(path: unknown): string {
  try {
    return typeof path === 'string' && noControl(path) && codePoints(path) <= PROSE_CAP && !scanSecrets(path).length ? path : 'the path given';
  } catch {
    return 'the path given';
  }
}

/**
 * Reads atlas-prose.json's text: `{ ok: true, modules }`, or `{ ok: false, problem }` for the first problem found, the
 * whole store refused. null (no file) is an empty store. A problem never quotes the file. Never throws.
 */
export function readAtlasProse(text: unknown): ProseRead {
  const refuse = (problem: string): ProseRead => ({ ok: false, problem });
  try {
    if (text === null) return { ok: true, modules: [] };
    if (typeof text !== 'string') return refuse('the store is not text');
    let store: unknown;
    try { store = JSON.parse(text); } catch { return refuse('not valid JSON'); }
    if (!isPlain(store)) return refuse('the top level is not an object');
    const { version, modules } = store;
    if (version !== PROSE_VERSION) {
      return refuse(Number.isSafeInteger(version) && typeof version === 'number' && version > PROSE_VERSION ? `version ${version} was written by a newer factory; this one reads version ${PROSE_VERSION}` : `version is not ${PROSE_VERSION}`);
    }
    if (!Array.isArray(modules)) return refuse('modules is not a list');
    const records: unknown[] = modules;
    const checked: ProseRecord[] = [];
    const positions = new Map<string, number>();
    for (const [index, record] of records.entries()) {
      if (!isProseRecord(record)) {
        const { value: problem } = proseRecordProblems(record).next();
        return refuse(`module ${index + 1}: ${problem}`);
      }
      const earlier = positions.get(record.path);
      if (earlier !== undefined) return refuse(`module ${index + 1}: the path is already module ${earlier}`);
      positions.set(record.path, index + 1);
      checked.push(record);
    }
    return { ok: true, modules: checked };
  } catch {
    return refuse('the store cannot be read');
  }
}

/** atlas-prose.json's text: 2-space JSON and a trailing newline, the records sorted by path, each with only the keys of PROSE_KEYS in that order. */
export function atlasProseText(modules: readonly ProseRecord[]): string {
  const records = [...modules].sort(byProsePath).map((r) => Object.fromEntries(PROSE_KEYS.map((k) => [k, r[k]])));
  return `${JSON.stringify({ version: PROSE_VERSION, modules: records }, null, 2)}\n`;
}

/**
 * Records module prose at `now` (an ISO string): `{ modules, record }`, the new record replacing any earlier one for
 * its path, sorted by path; the given array is not changed. input `{ path, sha256, purpose, conventions, job,
 * modulePaths }`, modulePaths the atlas modules of the tree that was hashed. Each text is trimmed and nothing else.
 * Throws its refusal, the first that applies: a store that is not a list, a path modulePaths does not hold, a time
 * that is not a date, then every problem of the record check, by field and rule and never by the text.
 */
export function setAtlasProse(modules: readonly ProseRecord[], input: unknown, now: unknown): ProseChange {
  if (!Array.isArray(modules)) throw new Error(PROSE_NOT_LIST);
  const given = isPlain(input) ? input : {};
  const { path, modulePaths } = given;
  if (typeof path !== 'string' || !Array.isArray(modulePaths) || !modulePaths.includes(path)) {
    throw new Error(`The prose was not recorded: the atlas does not hold ${prosePathShown(path)}.`);
  }
  if (typeof now !== 'string' || !Number.isFinite(Date.parse(now))) throw new Error('The prose was not recorded: the time is not a date.');
  const trim = (v: unknown): unknown => (typeof v === 'string' ? v.trim() : v);
  const { conventions } = given;
  const record = {
    path,
    sha256: given.sha256,
    purpose: trim(given.purpose),
    conventions: conventions === undefined ? [] : Array.isArray(conventions) ? Array.from(conventions, trim) : conventions,
    job: given.job ?? null,
    recordedAt: now,
  };
  const problems = [...proseRecordProblems(record)];
  if (problems.length || !isProseRecord(record)) throw new Error(`The prose was not recorded: ${problems.join('; ')}.`);
  return { modules: [...modules.filter((m) => !(isPlain(m) && m.path === path)), record].sort(byProsePath), record };
}

/** The store without the record for `path`: `{ modules, record }`, the others kept in order. The path need not be a module. */
export function removeAtlasProse(modules: readonly ProseRecord[], path: unknown): ProseChange {
  if (!Array.isArray(modules)) throw new Error(PROSE_NOT_LIST);
  const record = modules.find((m) => isPlain(m) && m.path === path);
  if (!record) throw new Error(`No module prose for ${prosePathShown(path)}.`);
  return { modules: modules.filter((m) => m !== record), record };
}

/**
 * The staleness rule: 'current' exactly when record is a plain object, entrySha256 is 64 lower-case hex digits and the
 * record's sha256 equals it; else 'stale'. recordedAt is never read. Never throws.
 */
export function atlasProseState(record: unknown, entrySha256: unknown): 'current' | 'stale' {
  try {
    return isPlain(record) && typeof entrySha256 === 'string' && SHA256_HEX.test(entrySha256) && record.sha256 === entrySha256 ? 'current' : 'stale';
  } catch {
    return 'stale';
  }
}

/**
 * options.prose's records by path, when it is an array: each read once in its own try into a copy of its six fields, a
 * record whose read throws skipped, and kept only when it passes the record check and is the first such for its path.
 */
export function proseByPath(options: unknown): Map<string, ProseRecord> {
  const out = new Map<string, ProseRecord>();
  if (!isPlain(options) || !Array.isArray(options.prose)) return out;
  const items: unknown[] = options.prose;
  for (const item of items) {
    try {
      if (!isPlain(item)) continue;
      const record = Object.fromEntries(PROSE_KEYS.map((k) => [k, item[k]]));
      if (Array.isArray(record.conventions)) record.conventions = [...record.conventions];
      // A path that is not a string fails the record check.
      const { path } = record;
      if (typeof path === 'string' && !out.has(path) && isProseRecord(record)) out.set(path, record);
    } catch { /* a record whose read throws is skipped */ }
  }
  return out;
}

/** The lines a module prose record adds to its entry's block: none without one, the text when current, else the other-version line. */
export function proseLines(record: ProseRecord | undefined, entrySha256: unknown): string[] {
  if (!record) return [];
  if (atlasProseState(record, entrySha256) !== 'current') return [PROSE_OTHER_VERSION];
  return [`Purpose (recorded by an agent): ${record.purpose}`, ...record.conventions.map((c) => `- Convention: ${c}`)];
}
