// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Dependency manifests (package.json, Cargo.toml, go.mod, requirements*.txt, pyproject.toml): which file is one, and the dependencies a diff adds to it.
import { plainPath } from './paths.mts';
import type { DiffFile } from './diff.mts';

/** Where a manifest's walk is: null reports nothing; the other states are each kind's own. */
export type ManifestState = string | { peer: boolean } | { parent: string } | null;

/** What one step of a walk gives: the next state, and on an entry line the name it read and whether it counts. */
export type ManifestStep = [ManifestState] | [ManifestState, string | null | undefined | false, boolean];

/** One kind of dependency manifest (MANIFESTS). */
export interface ManifestKind {
  file: string | RegExp;
  lockfiles: readonly string[];
  weakLocks: readonly string[];
  ownDirOnly: boolean;
  start: ManifestState;
  local: RegExp | null;
  compare: (name: string) => string;
  entries: readonly RegExp[];
  patterns: Readonly<Record<string, RegExp>>;
  step(st: ManifestState, t: string): ManifestStep;
}

/** One dependency a diff adds: its name as written, its line in the new file, and whether it can need a lockfile change. */
export interface AddedDependency {
  name: string;
  line: number;
  counts: boolean | undefined;
}

// A line is a comment (`#[` is a Rust attribute). The gate's slop scan uses it too.
export const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#(?!\[))/;

// Dependency manifests, one row per kind. `file` matches the basename. `lockfiles` in the order a finding names them;
// `weakLocks` satisfy the lockfile rule when changed but never fire it; `ownDirOnly` never looks in a parent directory.
// `step(state, line)` gives [next state, name, counts]; a null state reports nothing. `entries` give a name in group 1
// (read on removed lines to cancel a bump or a move); `local` lines are collected, never walked. Every regex is anchored
// at line start, and each joins SCAN_PATTERNS through `patterns`.
const NPM_SECTION = /^\s*"(dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*:\s*\{\s*$/;
const NPM_ENTRY = /^\s*"([^"\\\s]+)"\s*:\s*"[^"\\]*"\s*(?:,\s*)?$/;
const NPM_BRACE = /[{}]/;
export const TOML_TABLE = /^\s*\[/;
export const TOML_KEY = /^\s*(\w[\w-]*)(?:\.\w+)?\s*=/;
const CARGO_TABLE = /^\s*\[\s*(?:target\.(?:"[^"]*"|'[^']*'|[\w-]+)\.)?(?:dev-|build-)?dependencies(?:\.([\w-]+))?\s*\]/;
const GO_REQUIRE = /^\s*require\s+([^\s()]+)\s+v\d\S*/;
const GO_REQUIRE_BLOCK = /^\s*require\s*\(\s*(?:\/\/.*)?$/;
const GO_CLOSE = /^\s*\)/;
const GO_ENTRY = /^\s*([^\s()]+)\s+v\d\S*/;
const GO_LOCAL_REPLACE = /^\s*(?:replace\s+)?([^\s()]+)\s+(?:v\S*\s+)?=>\s*\.{0,2}[\\/]/;
const REQUIREMENTS_FILE = /^requirements[^/]*\.txt$/;
const REQUIREMENT = /^\s*([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\]\s*)?(?:[<>=!~;@#]|$)/;
const PY_PROJECT = /^\s*\[\s*project\s*\]/;
const PY_EXTRAS = /^\s*\[\s*project\.optional-dependencies\s*\]/;
const POETRY_TABLE = /^\s*\[\s*tool\.poetry\.(?:dependencies|dev-dependencies|group\.[\w-]+\.dependencies)\s*\]/;
const PY_DEPS_ARRAY = /^\s*dependencies\s*=\s*\[\s*(?:#.*)?$/;
const PY_EXTRA_ARRAY = /^\s*[\w-]+\s*=\s*\[\s*(?:#.*)?$/;
const PY_ARRAY_ENTRY = /^\s*["']([A-Za-z0-9][\w.-]*)/;
const PY_ARRAY_CLOSE = /^\s*\]/;
export const lower = (name: string): string => name.toLowerCase();
export const pep503 = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-');

// The parts of a walk's state only package.json and pyproject.toml use.
const peerOf = (st: ManifestState): boolean | undefined => (typeof st === 'object' && st !== null && 'peer' in st ? st.peer : undefined);
const parentOf = (st: ManifestState): string | undefined => (typeof st === 'object' && st !== null && 'parent' in st ? st.parent : undefined);

/** A MANIFESTS row as written: the fields every kind shares a default for may be left out. */
type ManifestRow = Omit<ManifestKind, 'weakLocks' | 'ownDirOnly' | 'start' | 'local'> & Partial<Pick<ManifestKind, 'weakLocks' | 'ownDirOnly' | 'start' | 'local'>>;

const ROWS: ManifestRow[] = [
  {
    file: 'package.json', lockfiles: ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'],
    weakLocks: ['yarn.lock'], compare: lower, entries: [NPM_ENTRY], patterns: { NPM_SECTION, NPM_ENTRY, NPM_BRACE },
    step(st, t) {
      const h = t.match(NPM_SECTION);
      if (h) return [{ peer: h[1] === 'peerDependencies' }];
      const e = st && t.match(NPM_ENTRY);
      if (e) return [st, e[1], !peerOf(st)];
      return [st && NPM_BRACE.test(t) ? null : st];
    },
  },
  {
    file: 'Cargo.toml', lockfiles: ['Cargo.lock'], compare: lower, entries: [CARGO_TABLE, TOML_KEY], patterns: { TOML_TABLE, CARGO_TABLE, TOML_KEY },
    step(st, t) {
      if (!TOML_TABLE.test(t)) return [st, st && t.match(TOML_KEY)?.[1], true];
      const h = t.match(CARGO_TABLE);
      return h?.[1] ? [null, h[1], true] : [h ? 'table' : null];
    },
  },
  {
    file: 'go.mod', lockfiles: ['go.sum'], ownDirOnly: true, compare: lower, entries: [GO_REQUIRE, GO_ENTRY], local: GO_LOCAL_REPLACE,
    patterns: { GO_REQUIRE, GO_REQUIRE_BLOCK, GO_CLOSE, GO_ENTRY, GO_LOCAL_REPLACE },
    step(st, t) {
      const r = t.match(GO_REQUIRE);
      if (r) return [st, r[1], true];
      if (GO_REQUIRE_BLOCK.test(t)) return ['block'];
      if (GO_CLOSE.test(t)) return [null];
      return [st, st && t.match(GO_ENTRY)?.[1], true];
    },
  },
  {
    file: REQUIREMENTS_FILE, lockfiles: [], start: 'entries', compare: pep503, entries: [REQUIREMENT], patterns: { REQUIREMENTS_FILE, REQUIREMENT },
    step: (st, t) => [st, t.match(REQUIREMENT)?.[1], true],
  },
  {
    file: 'pyproject.toml', lockfiles: ['poetry.lock', 'uv.lock', 'pdm.lock'], compare: pep503, entries: [PY_ARRAY_ENTRY, TOML_KEY],
    patterns: { TOML_TABLE, PY_PROJECT, PY_EXTRAS, POETRY_TABLE, PY_DEPS_ARRAY, PY_EXTRA_ARRAY, PY_ARRAY_ENTRY, PY_ARRAY_CLOSE, TOML_KEY },
    step(st, t) {
      if (TOML_TABLE.test(t)) return [PY_PROJECT.test(t) ? 'project' : PY_EXTRAS.test(t) ? 'extras' : POETRY_TABLE.test(t) ? 'poetry' : null];
      if (typeof st === 'string' && (st === 'project' ? PY_DEPS_ARRAY.test(t) : st === 'extras' && PY_EXTRA_ARRAY.test(t))) return [{ parent: st }];
      const parent = parentOf(st);
      if (parent) return PY_ARRAY_CLOSE.test(t) ? [parent] : [st, t.match(PY_ARRAY_ENTRY)?.[1], true];
      const k = st === 'poetry' && t.match(TOML_KEY);
      return [st, k && k[1] !== 'python' ? k[1] : undefined, true];
    },
  },
];

/** The dependency manifests the gate reads, one frozen row per kind. */
export const MANIFESTS: readonly Readonly<ManifestKind>[] = Object.freeze(ROWS.map((k) => Object.freeze({ weakLocks: [], ownDirOnly: false, start: null, local: null, ...k })));

/** The manifest kind a path's basename names, or undefined. */
export const manifestKind = (path: unknown): Readonly<ManifestKind> | undefined => {
  const base = plainPath(String(path)).split('/').pop() ?? '';
  return MANIFESTS.find((k) => (typeof k.file === 'string' ? k.file === base : k.file.test(base)));
};

/** Whether a path is a dependency manifest the gate reads, by basename. */
export const isDependencyManifest = (path: unknown): boolean => Boolean(manifestKind(path));

/**
 * The dependencies one parsed diff file adds, [{ name, line, counts }] in line order, each name once. `text`, the file's
 * full new text, lets a section header far above a hunk be seen; when it is missing or disagrees with the diff, each
 * run of adjacent context and added lines is walked from an unknown state instead. A name also on a removed line is a
 * bump or a move, never reported. `counts` is false for a name that cannot need a lockfile change (npm
 * peerDependencies only, a go module replaced by a local path).
 */
export function addedDependencies(file: Pick<DiffFile, 'path' | 'added' | 'removed' | 'context'>, text: unknown): AddedDependency[] {
  const kind = manifestKind(file.path);
  if (!kind) return [];
  const added = new Set(file.added.map((l) => l.n));
  const lines = typeof text === 'string' ? text.split(/\r?\n/) : null;
  const segments: { n: number; text: string }[][] = [];
  if (lines && file.added.every((a) => lines[a.n - 1] === a.text)) segments.push(lines.map((t, i) => ({ n: i + 1, text: t })));
  else {
    let prev = NaN;
    for (const l of [...file.context, ...file.added].sort((a, b) => a.n - b.n)) {
      if (l.n !== prev + 1) segments.push([]);
      segments.at(-1)?.push(l);
      prev = l.n;
    }
  }
  const removed = new Set(file.removed.flatMap((l) => kind.entries.map((re) => l.text.match(re)?.[1]).filter((s): s is string => Boolean(s)).map(kind.compare)));
  const local = new Set<string>();
  const found = new Map<string, AddedDependency>();
  for (const segment of segments) {
    let st = kind.start;
    for (const { n, text: t } of segment) {
      if (COMMENT_LINE.test(t)) continue;
      const r = kind.local && t.match(kind.local);
      // Group 1 of every `local` pattern always takes part in a match.
      if (r) { local.add(kind.compare(r[1] ?? '')); continue; }
      const [next, name, counts] = kind.step(st, t);
      st = next;
      if (!name || !added.has(n)) continue;
      const key = kind.compare(name);
      if (!key || removed.has(key)) continue;
      const have = found.get(key);
      if (have) have.counts ||= counts;
      else found.set(key, { name, line: n, counts });
    }
  }
  return [...found.values()].map((d) => ({ ...d, counts: d.counts && !local.has(kind.compare(d.name)) }));
}
