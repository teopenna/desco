// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { matchesAny } from '../paths.mts';
import { isOneOf, isPlain } from '../values.mts';
import { BENCH_MARKERS, resolveHeadline } from './bench-headline.mts';
import { resolveImportList } from './import-union.mts';
import type { HeadlineBlock, HeadlineResolution } from './bench-headline.mts';
import type { ImportResolution, ResolvedImportBlock } from './import-union.mts';

/** One kind of base conflict the gate resolves itself (MECHANICAL_KINDS). */
export interface ConflictKind {
  kind: string;
  paths: readonly string[];
  /** For the `import-union` resolver: the module whose import list may conflict. */
  module?: string;
  resolver: string;
  /** `bench`: only in the factory's own repository, and on exact paths. */
  needs?: 'bench';
}

/**
 * The base conflicts the gate resolves itself, without a builder round. Frozen on purpose: a config key would let a
 * project widen a rule that skips the builder. Each kind names its resolver in RESOLVERS by name. A kind that
 * `needs: 'bench'` applies only in the factory's own repository (benchPresent), and matches its paths exactly.
 */
export const MECHANICAL_KINDS: readonly Readonly<ConflictKind>[] = Object.freeze([
  Object.freeze({ kind: 'core-import-list', paths: Object.freeze(['**/*.mjs', '**/*.mts', '**/*.js']), module: 'core.mts', resolver: 'import-union' }),
  Object.freeze({ kind: 'bench-scorecard', paths: Object.freeze(['bench/SCORECARD.md', 'bench/scorecard.json']), resolver: 'regenerate', needs: 'bench' as const }),
  Object.freeze({ kind: 'readme-headline', paths: Object.freeze(['README.md']), resolver: 'headline', needs: 'bench' as const }),
]);

/** A resolver's answer for one conflicted file: a text resolution, a record that waits for the bench, or why not. */
type Resolution = ImportResolution | { ok: true; how: 'regenerate' } | HeadlineResolution;

/** A conflict kind as classifyBaseConflict reads one: wellFormedKind checked it. */
interface UsableKind {
  kind: string;
  resolver: string;
  module?: unknown;
  paths: string[];
  needs?: unknown;
}

// Module-private, so no caller can add a resolver: a kind's `resolver` must be an own key here. A generated file's
// contents are not inspected: the bench rewrites it from the merged code.
const RESOLVERS: Readonly<Record<string, (text: string, kind: UsableKind) => Resolution>> = Object.freeze({
  // wellFormedKind lets an import-union kind through only with a non-empty string `module`.
  'import-union': (text: string, kind: UsableKind) => resolveImportList(text, { module: typeof kind.module === 'string' ? kind.module : '' }),
  regenerate: (): Resolution => ({ ok: true, how: 'regenerate' }),
  headline: resolveHeadline,
});

/** One conflicted file the gate resolves, as classifyBaseConflict gives it. */
export type ResolvedFile =
  | { path: string; kind: string; how: 'text'; text: string; blocks: ResolvedImportBlock[] }
  | { path: string; kind: string; how: 'regenerate'; conflicted?: boolean }
  | { path: string; kind: string; how: 'headline'; blocks: HeadlineBlock[] };

/** A stale headline line outside the conflict blocks that completeRegeneration rewrote: its 1-based line and its text. */
export interface StaleHeadline {
  line: number;
  was: string;
}

/** A resolved file as renderResolvedConflicts reads it: a headline record completed by completeRegeneration. */
export type RenderedFile = Exclude<ResolvedFile, { how: 'headline' }> | (Extract<ResolvedFile, { how: 'headline' }> & { rewritten: StaleHeadline[]; headline: string });

/** One conflicted file the gate cannot resolve itself, and why. */
export interface RefusedFile {
  path: string;
  reason: string;
}

/** classifyBaseConflict's answer: mechanical only when every conflicted file resolves. */
export interface ConflictClassification {
  mechanical: boolean;
  files: ResolvedFile[];
  refused: RefusedFile[];
}

const MODES = ['100644', '100755'];
export const nonEmpty = (s: unknown): s is string => typeof s === 'string' && s !== '';
const wellFormedKind = (k: unknown): k is UsableKind => isPlain(k) && nonEmpty(k.kind) && nonEmpty(k.resolver) && (k.resolver !== 'import-union' || nonEmpty(k.module))
  && Array.isArray(k.paths) && k.paths.every((p) => typeof p === 'string');
/** Is this the factory's own repository: does the `bench` fact list every bench marker? */
const benchPresent = (bench: unknown): boolean => Array.isArray(bench) && BENCH_MARKERS.every((m) => bench.includes(m));
const usableKind = (k: unknown, bench: boolean): k is UsableKind => wellFormedKind(k) && (k.needs === undefined || (k.needs === 'bench' && bench));
// A kind with `needs` names exact files; matchesAny would read a backslash as a folder separator.
const kindMatches = (path: string, k: UsableKind): boolean => (k.needs === undefined ? matchesAny(path, k.paths) : k.paths.includes(path));

/** Why the gate cannot resolve one conflicted file itself, or its resolution. */
function classifyFile(f: unknown, kinds: readonly UsableKind[], seen: ReadonlyMap<string, number>): { file: ResolvedFile } | { reason: string } {
  if (!isPlain(f) || !nonEmpty(f.path) || (seen.get(f.path) ?? 0) > 1) return { reason: 'the conflict facts for this file cannot be read' };
  const { path, stages } = f;
  if (!isPlain(stages) || Object.keys(stages).sort().join() !== '1,2,3') return { reason: 'git did not record all three stages of this file' };
  if (!['1', '2', '3'].every((k) => isOneOf(MODES, stages[k])) || stages['2'] !== stages['3']) return { reason: "a side is not a regular file, or the two sides' modes differ" };
  const { text } = f;
  if (typeof text !== 'string') return { reason: 'the file cannot be read as UTF-8 text' };
  const matching = kinds.filter((k) => kindMatches(path, k));
  if (!matching.length) return { reason: 'no conflict kind the gate resolves applies to this path' };
  let first: string | undefined;
  for (const k of matching) {
    const resolver = Object.hasOwn(RESOLVERS, k.resolver) ? RESOLVERS[k.resolver] : undefined;
    const res: Resolution = resolver ? resolver(text, k) : { ok: false, reason: `kind ${k.kind} names no resolver` };
    // A text resolver gives the final text; a regenerate or headline record waits for the bench (completeRegeneration).
    if (res.ok) {
      const { ok, ...r } = res;
      return { file: { path, kind: k.kind, how: 'text', ...r } };
    }
    first ??= res.reason;
  }
  // Every matching kind refused, so `first` holds the first one's reason.
  return { reason: first ?? 'no conflict kind the gate resolves applies to this path' };
}

/**
 * Which of the gate's conflicted files (job.mjs's gateConflictFacts) a mechanical kind resolves. Mechanical only when
 * every file resolves. `options.bench` is the bench markers tracked in the merge, for the kinds that need the bench.
 * Never throws: a malformed fact, kind or option refuses the file instead.
 */
export function classifyBaseConflict(conflicted: unknown, kinds: unknown = MECHANICAL_KINDS, options?: unknown): ConflictClassification {
  if (!Array.isArray(conflicted)) return { mechanical: false, files: [], refused: [] };
  const bench = benchPresent(isPlain(options) ? options.bench : undefined);
  const usable = Array.isArray(kinds) ? kinds.filter((k): k is UsableKind => usableKind(k, bench)) : [];
  const seen = new Map<string, number>();
  for (const f of conflicted) if (isPlain(f) && nonEmpty(f.path)) seen.set(f.path, (seen.get(f.path) ?? 0) + 1);
  const files: ResolvedFile[] = [];
  const refused: RefusedFile[] = [];
  for (const f of conflicted) {
    const r = classifyFile(f, usable, seen);
    if ('file' in r) files.push(r.file);
    else refused.push({ path: isPlain(f) && typeof f.path === 'string' ? f.path : '', reason: r.reason });
  }
  return { mechanical: conflicted.length > 0 && !refused.length, files, refused };
}

/** Does a resolution need the bench rerun before it can be committed: does any file regenerate or hold a headline? */
export function needsRegeneration(files: unknown): boolean {
  return Array.isArray(files) && files.some((f) => isPlain(f) && (f.how === 'regenerate' || f.how === 'headline'));
}
