// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The project profile (#470): what a job's agents would otherwise rediscover by listing folders and reading files, worked
// out once from the tracked file list and the base branch's recent commit subjects. Pure: job.mjs hands it the inputs.
import { DEFAULT_CONFIG } from './config/index.mts';
import { languageOf, languageTestGlobs } from './languages.mts';
import { matchesAny } from './paths.mts';
import { byCodeUnit, isCount, isPlain } from './values.mts';

/** One tracked file the profile reads. */
interface TrackedFile {
  path: string;
  bytes: number;
}

/** One check of the config whose command can be shown. */
type ShownCheck = Record<string, unknown> & { cmd: string };

// Tool settings a project keeps at known paths: their presence says which linter, formatter or type checker it runs.
const TOOL_FILES: readonly (readonly [RegExp, string])[] = [
  [/^(?:\.eslintrc(?:\.[a-z]+)?|eslint\.config\.[cm]?[jt]s)$/, 'ESLint'],
  [/^(?:\.prettierrc(?:\.[a-z]+)?|prettier\.config\.[cm]?js)$/, 'Prettier'],
  [/^biome\.jsonc?$/, 'Biome'],
  [/^tsconfig(?:\.[\w-]+)?\.json$/, 'TypeScript config'],
  [/^\.editorconfig$/, 'EditorConfig'],
  [/^(?:ruff\.toml|\.ruff\.toml)$/, 'Ruff'],
  [/^(?:\.flake8|setup\.cfg|tox\.ini)$/, 'Python tool config'],
  [/^(?:mypy\.ini|\.mypy\.ini)$/, 'mypy'],
  [/^pyproject\.toml$/, 'pyproject.toml'],
  [/^\.rubocop\.yml$/, 'RuboCop'],
  [/^\.golangci\.ya?ml$/, 'golangci-lint'],
  [/^(?:rustfmt\.toml|\.rustfmt\.toml|clippy\.toml)$/, 'rustfmt or Clippy'],
  [/^\.clang-(?:format|tidy)$/, 'clang-format or clang-tidy'],
  [/^(?:Directory\.Build\.props|\.globalconfig|stylecop\.json)$/, '.NET build settings'],
  [/^(?:checkstyle\.xml|\.scalafmt\.conf|detekt\.ya?ml|\.swiftlint\.yml)$/, 'JVM or Swift lint config'],
];
const CONVENTIONAL = /^(?:feat|fix|chore|docs|refactor|test|tests|build|ci|perf|style|revert)(?:\([^)\n]{1,40}\))?!?: \S/;
const SIZE_LISTED = 8;
const LARGE_BYTES = 40000;

/** The style of one file's base name without its extensions: kebab, snake, camel, Pascal, lower, or null for anything else. */
function nameStyle(base: string): string | null {
  const stem = base.replace(/^\.+/, '').split('.')[0] ?? '';
  if (!/[A-Za-z]/.test(stem) || stem.length < 2) return null;
  // Split on the separator rather than a repeated group, so no pattern here can backtrack (lesson L30).
  const words = (sep: string): boolean => stem.includes(sep) && stem.split(sep).every((w) => /^[a-z0-9]+$/.test(w));
  if (words('-')) return 'kebab-case';
  if (words('_')) return 'snake_case';
  if (/^[a-z][a-zA-Z0-9]*$/.test(stem)) return /[A-Z]/.test(stem) ? 'camelCase' : 'lower';
  if (/^[A-Z][a-zA-Z0-9]*$/.test(stem) && /[a-z]/.test(stem)) return 'PascalCase';
  return null;
}

/** How a test file is named, as a pattern with its stem replaced by x; null when none of the usual forms fits. */
function testPattern(path: string): string | null {
  const base = path.split('/').pop() ?? '';
  const forms: readonly (readonly [RegExp, (m: RegExpExecArray) => string])[] = [
    [/^.+(\.(?:test|spec)(?:-d)?\.[\w.]+)$/, (m) => `x${m[1]}`],
    [/^test_.+(\.\w+)$/, (m) => `test_x${m[1]}`],
    [/^.+(_(?:test|spec|unittest)\.\w+)$/, (m) => `x${m[1]}`],
    [/^.+((?:Tests?|Spec)\.\w+)$/, (m) => `X${m[1]}`],
    [/^test-.+(\.\w+)$/, (m) => `test-x${m[1]}`],
  ];
  for (const [re, name] of forms) {
    const m = re.exec(base);
    if (m) return name(m);
  }
  return null;
}

// Counts into a Map and returns its entries largest first, ties by key, so the output never depends on input order.
const ranked = (map: ReadonlyMap<string, number>): [string, number][] => [...map.entries()].sort((a, b) => b[1] - a[1] || byCodeUnit(a[0], b[0]));
const bump = (map: Map<string, number>, key: string, by = 1): void => { map.set(key, (map.get(key) ?? 0) + by); };
const pct = (n: number, of: number): string => `${Math.round((100 * n) / of)}%`;
// A file the profile names, in a code span; a name holding a backtick or a line break is left out by the caller.
const SAFE_PATH = /^[\w./@+ -]{1,200}$/;

/**
 * The size limit of profile.md.
 * Requires: cfg anything.
 * Ensures: cfg.profile.maxBytes when it is a safe integer of 0 or more, else DEFAULT_CONFIG's (3000); 0 turns the profile
 * off. Never throws.
 */
export function profileLimit(cfg: unknown): number {
  const v = isPlain(cfg) && isPlain(cfg.profile) ? cfg.profile.maxBytes : undefined;
  return isCount(v) ? v : DEFAULT_CONFIG.profile.maxBytes;
}

/**
 * The project profile, profile.md, for a job's agents to read before they explore (#470).
 * Requires: files the tracked files at the job's base as `[{ path, bytes }]`, paths with forward slashes; subjects the
 * base branch's recent commit subjects, newest first; cfg the config (its checks and slop.generated and slop.testPaths
 * are read). Any other value of an input counts as none.
 * Ensures: returns `{ text, reason }`. text is null with reason 'off' when profileLimit(cfg) is 0, and 'empty' when no
 * file is readable. Otherwise text is Markdown with, in order: the languages with their share of source files (up to 6);
 * the test files, their usual name patterns with an example each, and the folders holding most of them; the check
 * commands of cfg.checks; the dominant file-name style per top folder where one style names at least 60% of its files;
 * the lint, format and type-checker settings present; the commit subject style; and the tracked files over 40000 bytes,
 * largest first (up to 8), to read in parts. Generated files (slop.generated) count nowhere. When the text is longer than
 * the limit, whole lines are dropped from the end and a last line says so. The same inputs give the same text. Never throws.
 */
export function projectProfile({ files, subjects }: { files?: unknown; subjects?: unknown } = {}, cfg: unknown = DEFAULT_CONFIG): { text: string | null; reason: 'off' | 'empty' | 'error' | null } {
  try {
    const limit = profileLimit(cfg);
    if (limit === 0) return { text: null, reason: 'off' };
    const slop: Record<string, unknown> = isPlain(cfg) && isPlain(cfg.slop) ? cfg.slop : { generated: DEFAULT_CONFIG.slop.generated, testPaths: DEFAULT_CONFIG.slop.testPaths };
    const strings = (list: unknown[]): string[] => list.filter((g): g is string => typeof g === 'string');
    const generated = Array.isArray(slop.generated) ? strings(slop.generated) : [];
    const testGlobs = [...(Array.isArray(slop.testPaths) ? strings(slop.testPaths) : DEFAULT_CONFIG.slop.testPaths), ...languageTestGlobs()];
    const tracked: TrackedFile[] = [];
    for (const f of Array.isArray(files) ? files : []) {
      if (isPlain(f) && typeof f.path === 'string' && f.path && !f.path.startsWith('"') && isCount(f.bytes)) tracked.push({ path: f.path, bytes: f.bytes });
    }
    const list = tracked.filter((f) => !matchesAny(f.path, generated)).sort((a, b) => byCodeUnit(a.path, b.path));
    if (!list.length) return { text: null, reason: 'empty' };

    const lines = ['# Project profile', '', 'Worked out by the factory from the files tracked at the base and its recent commits. Read it before you list folders or open files to learn how this project is laid out; it is not a rule, so follow what the code around your change does when they differ.', ''];

    const langs = new Map<string, number>();
    for (const f of list) { const l = languageOf(f.path); if (l) bump(langs, l.name); }
    const sources = [...langs.values()].reduce((a, b) => a + b, 0);
    lines.push('## Languages', '', sources ? ranked(langs).slice(0, 6).map(([n, c]) => `${n} ${pct(c, sources)}`).join(', ') + ` of ${sources} source files.` : 'No source files in a language the factory knows.', '');

    const tests = list.filter((f) => matchesAny(f.path, testGlobs));
    lines.push('## Tests', '');
    if (!tests.length) lines.push('No test files found.', '');
    else {
      const patterns = new Map<string, number>();
      const example = new Map<string, string>();
      const folders = new Map<string, number>();
      for (const t of tests) {
        const p = testPattern(t.path);
        if (p) { bump(patterns, p); if (!example.has(p) && SAFE_PATH.test(t.path)) example.set(p, t.path); }
        const dir = t.path.includes('/') ? t.path.slice(0, t.path.lastIndexOf('/')) : '.';
        bump(folders, dir);
      }
      lines.push(`${tests.length} test files.`);
      for (const [p, c] of ranked(patterns).slice(0, 3)) lines.push(`- Named \`${p}\` (${c})${example.has(p) ? `, as \`${example.get(p)}\`` : ''}.`);
      const top = ranked(folders).slice(0, 3).filter(([d]) => SAFE_PATH.test(d));
      if (top.length) lines.push(`- Most live in ${top.map(([d, c]) => `\`${d}/\` (${c})`).join(', ')}.`);
      lines.push('');
    }

    const given: unknown[] = isPlain(cfg) && Array.isArray(cfg.checks) ? cfg.checks : [];
    const checks = given.filter((c): c is ShownCheck => isPlain(c) && typeof c.cmd === 'string' && c.cmd.trim() !== '' && !/[\r\n`]/.test(c.cmd));
    lines.push('## Checks the gate runs', '', ...(checks.length ? checks.slice(0, 6).map((c) => `- ${typeof c.name === 'string' && /^[\w .-]{1,40}$/.test(c.name) ? `${c.name}: ` : ''}\`${c.cmd.trim()}\``) : ['None configured.']), '');

    const byTop = new Map<string, Map<string, number>>();
    for (const f of list) {
      const parts = f.path.split('/');
      const top = (parts.length > 1 ? parts[0] : undefined) ?? '.';
      const style = nameStyle(parts.at(-1) ?? '');
      if (!style || style === 'lower') continue;
      const counts = byTop.get(top) ?? new Map<string, number>();
      byTop.set(top, counts);
      bump(counts, style);
    }
    const styles = [...byTop.entries()].filter(([top]) => SAFE_PATH.test(top)).flatMap(([top, counts]): [string, string, number, number][] => {
      const total = [...counts.values()].reduce((a, b) => a + b, 0);
      const first = ranked(counts)[0];
      if (first === undefined) return [];
      const [style, n] = first;
      return total >= 3 && n / total >= 0.6 ? [[top, style, n, total]] : [];
    }).sort((a, b) => b[3] - a[3] || (a[0] < b[0] ? -1 : 1)).slice(0, 8);
    lines.push('## File names', '', ...(styles.length ? styles.map(([top, style, n, total]) => `- \`${top === '.' ? './' : `${top}/`}\`: ${style} (${n} of ${total} names with more than one word)`) : ['No folder has one dominant style.']), '');

    const tools = new Set<string>();
    for (const f of list) {
      const base = f.path.split('/').pop() ?? '';
      for (const [re, name] of TOOL_FILES) if (re.test(base)) tools.add(name);
    }
    lines.push('## Lint, format and type settings', '', tools.size ? `${[...tools].sort().join(', ')}. Follow their rules; do not change them in passing.` : 'None found.', '');

    const subs = strings(Array.isArray(subjects) ? subjects : []).filter((s) => s.trim()).slice(0, 50);
    lines.push('## Commit subjects', '');
    if (!subs.length) lines.push('No commits read.', '');
    else {
      const conv = subs.filter((s) => CONVENTIONAL.test(s)).length;
      const lengths = subs.map((s) => s.length).sort((a, b) => a - b);
      const median = lengths[Math.floor(lengths.length / 2)];
      const style = conv / subs.length >= 0.6 ? 'Conventional Commits (`type(scope): summary`)' : conv === 0 ? 'plain sentences, no type prefix' : 'mixed: some with a Conventional Commits prefix, most without';
      lines.push(`${style}: ${conv} of the last ${subs.length} use a type prefix; the median subject is ${median} characters.`, '');
    }

    const large = list.filter((f) => f.bytes > LARGE_BYTES && SAFE_PATH.test(f.path)).sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1)).slice(0, SIZE_LISTED);
    if (large.length) lines.push('## Large files', '', 'Search these or read them in parts; do not read them whole.', '', ...large.map((f) => `- \`${f.path}\` (${Math.round(f.bytes / 1000)} KB)`), '');

    let text = `${lines.join('\n').trimEnd()}\n`;
    if (Buffer.byteLength(text) > limit) {
      const cut = `\n(Cut to profile.maxBytes, ${limit} bytes.)\n`;
      const kept: string[] = [];
      let used = Buffer.byteLength(cut);
      for (const l of text.split('\n')) {
        const n = Buffer.byteLength(l) + 1;
        if (used + n > limit) break;
        kept.push(l);
        used += n;
      }
      text = `${kept.join('\n').trimEnd()}\n${cut}`;
    }
    return { text, reason: null };
  } catch {
    return { text: null, reason: 'error' };
  }
}
