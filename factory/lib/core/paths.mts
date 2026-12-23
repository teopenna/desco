// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from './config/index.mts';
import { isCount, isPlain } from './values.mts';

// Untyped modules still import isPlain from here; typed ones take it from values.mts.
export { isPlain };

/** Options for matching a glob. */
export interface GlobOptions {
  ignoreCase?: boolean;
}

/** The part of a config the charter and front-page rules read. */
interface GlobsConfig {
  charter?: unknown;
  frontPage?: unknown;
}

const isGlobList = (v: unknown): v is string[] => Array.isArray(v) && v.every((g) => typeof g === 'string' && g);

export function slugify(title: unknown, max = 40): string {
  const s = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return (s.slice(0, max).replace(/-+$/, '')) || 'job';
}

export function globToRegExp(glob: string, { ignoreCase = false }: GlobOptions = {}): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, ignoreCase ? 'i' : '');
}

export function matchesAny(path: string, globs: readonly string[] = [], { ignoreCase = false }: GlobOptions = {}): boolean {
  const p = path.replace(/\\/g, '/');
  return globs.some((g) => globToRegExp(g, { ignoreCase }).test(p));
}

/** matchesAny over one glob list, compiled once: for testing many paths against the same globs. */
export function globMatcher(globs: readonly string[]): (path: string) => boolean {
  const res = globs.map((g) => globToRegExp(g));
  return (path) => {
    const p = path.replace(/\\/g, '/');
    return res.some((re) => re.test(p));
  };
}

/** The effective charter globs: cfg.charter when it is a list of non-empty strings ([] turns the charter off), else the default. */
export function charterGlobs(cfg: GlobsConfig | null | undefined = DEFAULT_CONFIG): string[] {
  const c = cfg?.charter;
  return isGlobList(c) ? c : DEFAULT_CONFIG.charter;
}

/** The string entries of `paths` that match one of `globs`, case-insensitively, in input order without duplicates and in their original spelling. */
function rootGlobFiles(paths: unknown, globs: readonly string[]): string[] {
  if (!Array.isArray(paths)) return [];
  const res = globs.map((g) => new RegExp(globToRegExp(g).source, 'i'));
  const found = new Set<string>();
  for (const p of paths) if (typeof p === 'string' && res.some((re) => re.test(p.replace(/\\/g, '/')))) found.add(p);
  return [...found];
}

/** The paths that are product charter files, case-insensitively, in input order without duplicates and in their original spelling. */
export function charterFiles(paths: unknown, cfg: GlobsConfig | null | undefined = DEFAULT_CONFIG): string[] {
  return rootGlobFiles(paths, charterGlobs(cfg));
}

/** The effective front-page globs: cfg.frontPage when it is a list of non-empty strings ([] turns the rule off), else the default. */
export function frontPageGlobs(cfg: GlobsConfig | null | undefined = DEFAULT_CONFIG): string[] {
  const g = cfg?.frontPage;
  return isGlobList(g) ? g : DEFAULT_CONFIG.frontPage;
}

/** The paths that are front-page files, case-insensitively, in input order without duplicates and in their original spelling. */
export function frontPageFiles(paths: unknown, cfg: GlobsConfig | null | undefined = DEFAULT_CONFIG): string[] {
  return rootGlobFiles(paths, frontPageGlobs(cfg));
}


/** Is `v` a value slop setting `key` can take? */
export function slopValue(key: string, v: unknown): boolean {
  if (key === 'mode') return v === 'fail' || v === 'warn';
  if (key === 'maxDiffLines' || key === 'maxNewFileLines') return isCount(v);
  if (key === 'diffCeiling') return v === null || isCount(v);
  // Each entry is checked by compileSlopRules in the branch's own scan, so a bad one is a blocking finding there.
  if (key === 'rules') return Array.isArray(v);
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/** Undo git's quoting of a path column ("src/\303\251.css" under core.quotePath): escapes and octal UTF-8 bytes. */
export function unquoteGitPath(col: string): string {
  if (col.length < 2 || !col.startsWith('"') || !col.endsWith('"')) return col;
  const ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  for (const [, esc, ch] of col.slice(1, -1).matchAll(/\\([0-7]{1,3}|.)|(.)/gsu)) {
    if (ch !== undefined) bytes.push(...encoder.encode(ch));
    else if (esc === undefined) continue;
    else if (/^[0-7]/.test(esc)) bytes.push(parseInt(esc, 8) & 0xff);
    else {
      const code = Object.hasOwn(ESCAPES, esc) ? ESCAPES[esc] : undefined;
      bytes.push(...(code === undefined ? encoder.encode(`\\${esc}`) : [code]));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Every path in `git diff --name-status` output (a rename gives the old path and the new), first-seen order, once each. */
export function changedPaths(nameStatus: unknown): string[] {
  if (typeof nameStatus !== 'string') return [];
  const paths = nameStatus.split('\n').flatMap((row) => row.replace(/\r$/, '').split('\t').slice(1)).map(unquoteGitPath);
  return [...new Set(paths.filter(Boolean))];
}

// A parsed diff path as the file system names it: parseDiff keeps a git-quoted path quoted, with its b/ prefix inside.
export const plainPath = (p: string): string => (p.startsWith('"') ? unquoteGitPath(p).replace(/^b\//, '') : p);
