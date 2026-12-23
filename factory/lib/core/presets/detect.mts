// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// Choosing a preset: the paths StackFacts may hold (stackReads) and the one preset the facts match (stackPreset).
// Callers import from core.mts, not from here.
import { globToRegExp } from '../paths.mts';
import { isPlain } from '../values.mts';
import { STACK_FOLLOW_MAX, STACK_PRESETS, STACK_ROOT_MAX } from './stacks.mts';
import type { StackFacts, StackPresetResult } from './types.mts';

/** A preset entry as presetSnapshot reads it: its functions are the entry's own, called only inside a try. */
interface PresetSnapshot {
  id: string;
  name: string;
  note: string;
  probes: string[];
  rootGlobs: string[];
  follow: ((facts: StackFacts) => unknown) | null;
  detect: (facts: StackFacts) => unknown;
  config: unknown;
}

/** A function of a preset entry, called with StackFacts; the caller narrows what it returns. */
const isPresetFunction = (v: unknown): v is (facts: StackFacts) => unknown => typeof v === 'function';

/** A preset entry read once into a plain snapshot, or null when the entry is not a usable preset or a read throws. */
function presetSnapshot(entry: unknown): PresetSnapshot | null {
  try {
    if (!isPlain(entry)) return null;
    const { id, name, note, probes, rootGlobs, follow, detect, config } = entry;
    if (typeof id !== 'string' || typeof name !== 'string' || !isPresetFunction(detect)) return null;
    return {
      id,
      name,
      note: typeof note === 'string' ? note : '',
      probes: Array.isArray(probes) ? probes.filter((p): p is string => typeof p === 'string') : [],
      rootGlobs: Array.isArray(rootGlobs) ? rootGlobs.filter((g): g is string => typeof g === 'string' && g !== '' && !g.includes('/')) : [],
      follow: isPresetFunction(follow) ? follow : null,
      detect,
      config,
    };
  } catch {
    return null;
  }
}

/** The usable entries of `presets` (an array, else none), each read once into a snapshot. */
const presetSnapshots = (presets: unknown): PresetSnapshot[] => (Array.isArray(presets) ? presets : []).map(presetSnapshot).filter((s) => s !== null);

/**
 * Whether a path a preset's follow names may be read: 1 to 260 code units, `/` separators, every segment non-empty and
 * neither `.` nor `..`, no leading `/`, no backslash, no `:` and no control or line-breaking character.
 */
function stackPathOk(path: unknown): path is string {
  if (typeof path !== 'string' || path.length < 1 || path.length > 260 || path[0] === '/') return false;
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);
    if (c < 32 || c === 92 || c === 58 || c === 127 || c === 133 || c === 8232 || c === 8233) return false;
  }
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** A new object holding `entries` ([key, value] pairs) as own data properties, so a `__proto__` key stays an own key. */
function ownObject<T>(entries: readonly (readonly [string, T])[]): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of entries) Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  return out;
}

/**
 * The paths StackFacts may hold, one round at a time. With `facts` not a plain object, round one: every preset's probes
 * in first-seen order, then the names in `rootNames` that match a preset's rootGlobs (without regard to case), sorted
 * and cut to STACK_ROOT_MAX. With `facts` a plain object, round two: what each preset's follow lists from a frozen
 * snapshot of `facts`, without round-one paths and repeats, in first-seen order, cut to STACK_FOLLOW_MAX. A follow that
 * throws or returns no array gives nothing. Pure; never throws.
 */
export function stackReads(rootNames: unknown, facts: unknown, presets: unknown = STACK_PRESETS): string[] {
  try {
    const snapshots = presetSnapshots(presets);
    const probes = [...new Set(snapshots.flatMap((s) => s.probes))];
    const globs = [...new Set(snapshots.flatMap((s) => s.rootGlobs))].map((glob) => globToRegExp(glob, { ignoreCase: true }));
    const isProbe = new Set(probes);
    const roots = new Set<string>();
    for (const name of Array.isArray(rootNames) ? rootNames : []) {
      if (stackPathOk(name) && !name.includes('/') && !isProbe.has(name) && globs.some((re) => re.test(name))) roots.add(name);
    }
    const roundOne = [...probes, ...[...roots].sort().slice(0, STACK_ROOT_MAX)];
    if (!isPlain(facts)) return roundOne;
    const { files, dirs } = facts;
    const fileEntries = isPlain(files)
      ? Object.keys(files).flatMap((key): [string, string][] => {
        const text = files[key];
        return typeof text === 'string' ? [[key, text]] : [];
      })
      : [];
    const snapshot: StackFacts = Object.freeze({
      files: Object.freeze(ownObject(fileEntries)),
      dirs: Object.freeze(Array.isArray(dirs) ? dirs.filter((d): d is string => typeof d === 'string') : []),
    });
    const skip = new Set(roundOne);
    const followed: string[] = [];
    for (const { follow } of snapshots) {
      if (!follow) continue;
      const listed: unknown[] = [];
      try {
        const out = follow(snapshot);
        if (!Array.isArray(out)) continue;
        const length = out.length;
        for (let i = 0; i < length; i++) listed.push(out[i]);
      } catch {
        continue;
      }
      for (const path of listed) {
        if (stackPathOk(path) && !skip.has(path)) { skip.add(path); followed.push(path); }
      }
    }
    return followed.slice(0, STACK_FOLLOW_MAX);
  } catch {
    return [];
  }
}

/**
 * The stack preset `facts` (StackFacts) match: `{ stack: { id, name, note }, matched: [id], config }` when exactly
 * one preset's `detect` returns true and its `config` gives a plain, cloneable object; otherwise `stack` and `config`
 * are null and `matched` lists every matching id in `presets` order. It passes detect and config only the paths
 * stackReads names for the root names among the keys of facts.files: round one, then the follow paths of the round-one
 * facts. Pure; never throws.
 */
export function stackPreset(facts: unknown, presets: unknown = STACK_PRESETS): StackPresetResult {
  const none: StackPresetResult = { stack: null, matched: [], config: null };
  try {
    const snapshots = presetSnapshots(presets);
    const probes = [...new Set(snapshots.flatMap((s) => s.probes))];
    const readFiles: Record<string, string> = {};
    const read: { files: Record<string, string>; dirs: string[] } = { files: readFiles, dirs: [] };
    if (isPlain(facts)) {
      const { files, dirs } = facts;
      if (Array.isArray(dirs)) read.dirs = dirs.filter((d): d is string => typeof d === 'string' && probes.includes(d));
      if (isPlain(files)) {
        const copy = (paths: readonly string[]): void => {
          for (const p of paths) {
            if (!Object.hasOwn(files, p)) continue;
            const text = files[p];
            if (typeof text === 'string') Object.defineProperty(readFiles, p, { value: text, enumerable: true, writable: true, configurable: true });
          }
        };
        const names = Object.keys(files).filter((p) => !p.includes('/') && typeof files[p] === 'string');
        copy(stackReads(names, null, presets));
        copy(stackReads(names, read, presets));
      }
    }
    const matches = snapshots.filter((s) => {
      try {
        return s.detect(read) === true;
      } catch {
        return false;
      }
    });
    const matched = matches.map((s) => s.id);
    if (matches.length !== 1) return { ...none, matched };
    // Exactly one match, so `only` is always there.
    const [only] = matches;
    if (only === undefined) return { ...none, matched };
    const { id, name, note, config } = only;
    try {
      if (!isPresetFunction(config)) return { ...none, matched };
      const out = config(read);
      if (!isPlain(out)) return { ...none, matched };
      return { stack: { id, name, note }, matched, config: structuredClone(out) };
    } catch {
      return { ...none, matched };
    }
  } catch {
    return none;
  }
}
