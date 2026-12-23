// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Duplicated code (#504, a growth guard for #465): a run of lines a job adds that already exists elsewhere in the
// repository is a copy, and the lesson "look for an existing helper first" has not stopped copies as advice. job.mjs
// reads the tracked source files at the gated commit; these functions decide which files count and what is a copy.
import { DEFAULT_CONFIG } from './config/index.mts';
import { parseDiff } from './diff.mts';
import { globToRegExp } from './paths.mts';
import { languageOf, languageTestGlobs } from './languages.mts';
import { dig, isOneOf, isPlain, stringList } from './values.mts';
import type { CheckMode } from './config-types.mts';
import type { DiffLine } from './diff.mts';

/** The duplication settings, read from cfg.duplication with defaults. */
export interface DuplicationSettings {
  mode: CheckMode;
  minLines: number;
}

/** Where a window of meaningful lines starts: a file and its 1-based line. */
export interface DuplicatePlace {
  file: string;
  line: number;
}

/** One added run that repeats code already in the repository. */
export interface DuplicateFinding {
  rule: 'duplicated-block';
  blocking: boolean;
  file: string;
  line: number;
  end: number;
  lines: number;
  copyOf: DuplicatePlace;
}

/** What duplicateFindings returns: the settings used, how many files were compared, and the findings. */
export interface DuplicationResult extends DuplicationSettings {
  files: number;
  findings: DuplicateFinding[];
}

// A meaningful line and its 1-based line number.
interface NumberedLine {
  n: number;
  t: string;
}

// A run of consecutive added lines.
interface AddedRun {
  start: number;
  end: number;
  lines: DiffLine[];
}

export const DUPLICATION_MODES: readonly CheckMode[] = ['off', 'flag', 'block'];
// What the gate reads: at most this many files, each at most this many bytes. A repository past them is read in part,
// and the gate file says so.
export const DUPLICATION_LIMITS = Object.freeze({ files: 5000, bytes: 262144 });
const MIN_CHARS = 4; // a line with fewer non-space characters than this (`});`, `end`) proves nothing when it matches
// A line that only opens or closes, only comments, or only imports: shared by unrelated code, so never part of a copy.
const NOISE = [
  /^[\s{}()[\];,.]*$/,
  /^(?:\w+\s+as\s+)?[\w$]+,?$/, // a bare name in an import, export or argument list
  /^(?:\/\/|#|\*|\/\*|\*\/|<!--|--|;)/,
  /^(?:import\b|export\s+(?:\*|\{[^}]*\})\s+from\b|from\s+\S+\s+import\b|using\s+[\w.]+;|#include\b|package\s+[\w.]+;?$|require\(|const\s+\{?[\w\s,]*\}?\s*=\s*require\()/,
];

// A whole number of 3 or more, as minLines must be.
const isMinLines = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 3;

/**
 * The duplication settings: `{ mode, minLines }`.
 * Requires: cfg anything. Ensures: mode one of DUPLICATION_MODES (default 'flag'); minLines a safe integer of 3 or more
 * (default 6). Never throws.
 */
export function duplicationSettings(cfg: unknown): DuplicationSettings {
  const d = isPlain(cfg) && isPlain(cfg.duplication) ? cfg.duplication : {};
  const def = DEFAULT_CONFIG.duplication;
  return {
    mode: isOneOf(DUPLICATION_MODES, d.mode) ? d.mode : def.mode,
    minLines: isMinLines(d.minLines) ? d.minLines : def.minLines,
  };
}

/**
 * The problems of cfg.duplication, for the config check. Ensures: [] when it is absent or valid; one string per
 * problem otherwise. Never throws.
 */
export function duplicationConfigProblems(cfg: unknown): string[] {
  if (!isPlain(cfg) || cfg.duplication === undefined) return [];
  if (!isPlain(cfg.duplication)) return ['duplication must be an object.'];
  const { mode, minLines } = cfg.duplication;
  const problems: string[] = [];
  if (mode !== undefined && !isOneOf(DUPLICATION_MODES, mode)) problems.push(`duplication.mode must be one of ${DUPLICATION_MODES.join(', ')} (it is ${JSON.stringify(mode)}).`);
  if (minLines !== undefined && !isMinLines(minLines)) problems.push(`duplication.minLines must be a whole number, 3 or more (it is ${JSON.stringify(minLines)}).`);
  return problems;
}

// Tests, generated files and ignored paths: copies there are fixtures and output, not code to share.
function excluded(cfg: unknown): (p: string) => boolean {
  const slop = isPlain(cfg) && isPlain(cfg.slop) ? cfg.slop : {};
  const res = [...stringList(slop.testPaths), ...languageTestGlobs(), ...stringList(slop.generated), ...stringList(slop.ignorePaths)].map((g) => globToRegExp(g));
  return (p) => res.some((re) => re.test(p));
}

/**
 * The tracked files the duplication check reads: source files of a language the factory knows, outside test,
 * generated and ignored paths, at most DUPLICATION_LIMITS.files of them, in the order given. [] when the mode is off.
 * Requires: tracked a list of repository paths, cfg anything. Never throws.
 */
export function duplicationSourcePaths(tracked: unknown, cfg: unknown): string[] {
  try {
    if (duplicationSettings(cfg).mode === 'off') return [];
    const out = excluded(cfg);
    return stringList(tracked).filter((p) => !p.startsWith('"') && languageOf(p) && !out(p.replace(/\\/g, '/'))).slice(0, DUPLICATION_LIMITS.files);
  } catch {
    return [];
  }
}

// The line as compared: trimmed with runs of white space as one space, or null when it is noise.
function meaningful(text: string): string | null {
  const t = text.trim().replace(/\s+/g, ' ');
  if (t.replace(/\s/g, '').length < MIN_CHARS || NOISE.some((re) => re.test(t))) return null;
  return t;
}

// A file's meaningful lines as [{ n, t }], n counted from 1.
function lineSeq(text: string): NumberedLine[] {
  const seq: NumberedLine[] = [];
  text.split(/\r?\n/).forEach((line, i) => { const t = meaningful(line); if (t) seq.push({ n: i + 1, t }); });
  return seq;
}

// The window of `size` meaningful lines starting at i: its first and last line and its text as compared, or null
// when the window runs past the end.
function windowAt(seq: readonly NumberedLine[], i: number, size: number): { first: NumberedLine; last: NumberedLine; key: string } | null {
  const lines = seq.slice(i, i + size);
  const first = lines[0];
  const last = lines.at(-1);
  if (lines.length < size || !first || !last) return null;
  return { first, last, key: lines.map((l) => l.t).join('\n') };
}

/**
 * The copies a diff adds: for each changed source file, each run of added lines holding at least minLines meaningful
 * lines in a row that also appear, in the same order, in a file of `files` other than where they were added. Windows
 * of minLines meaningful lines are compared; overlapping matches merge into one finding.
 * Requires: diff a unified diff (the gate's base...head), files `{ path: text }` at the gated commit (from
 * duplicationSourcePaths, the changed files included; any other file is left out here too), cfg anything.
 * Ensures: `{ mode, minLines, files, findings }`; each finding `{ rule: 'duplicated-block', blocking, file, line, end,
 * lines, copyOf: { file, line } }` with blocking true only in 'block' mode; findings sorted by file then line; no
 * findings when the mode is off. `files` is how many files were compared. Never throws.
 */
export function duplicateFindings({ diff, files, cfg }: { diff?: unknown; files?: unknown; cfg?: unknown } = {}): DuplicationResult {
  const { mode, minLines } = duplicationSettings(cfg);
  const result: DuplicationResult = { mode, minLines, files: 0, findings: [] };
  if (mode === 'off') return result;
  try {
    const given = isPlain(files) ? Object.entries(files).filter((e): e is [string, string] => typeof e[1] === 'string') : [];
    const kept = new Set(duplicationSourcePaths(given.map(([p]) => p), cfg));
    const texts = given.filter(([p]) => kept.has(p));
    result.files = texts.length;
    const allowed = new Set(texts.map(([p]) => p));
    // Every window of minLines meaningful lines, by its text: up to 4 places it starts.
    const index = new Map<string, DuplicatePlace[]>();
    for (const [path, text] of texts) {
      const seq = lineSeq(text);
      for (let i = 0; i + minLines <= seq.length; i++) {
        const w = windowAt(seq, i, minLines);
        if (!w) continue;
        const at = index.get(w.key);
        if (!at) index.set(w.key, [{ file: path, line: w.first.n }]);
        else if (at.length < 4) at.push({ file: path, line: w.first.n });
      }
    }
    const findings: DuplicateFinding[] = [];
    for (const file of parseDiff(typeof diff === 'string' ? diff : '')) {
      if (!allowed.has(file.path)) continue;
      // Runs of consecutive added lines; the noise in them is skipped, as in the index.
      const runs: AddedRun[] = [];
      for (const a of file.added) {
        const last = runs.at(-1);
        if (last && a.n === last.end + 1) { last.end = a.n; last.lines.push(a); } else runs.push({ start: a.n, end: a.n, lines: [a] });
      }
      for (const run of runs) {
        const seq = run.lines.flatMap((a): NumberedLine[] => { const t = meaningful(a.text); return t ? [{ n: a.n, t }] : []; });
        let open: { f: DuplicateFinding; next: number } | null = null;
        for (let i = 0; i + minLines <= seq.length; i++) {
          const w = windowAt(seq, i, minLines);
          if (!w) continue;
          const copy = (index.get(w.key) ?? []).find((o) => o.file !== file.path || o.line < run.start || o.line > run.end);
          if (!copy) { open = null; continue; }
          const end = w.last.n;
          if (open && open.next === i) { open.f.end = end; open.f.lines += 1; open.next = i + 1; continue; }
          const f: DuplicateFinding = { rule: 'duplicated-block', blocking: mode === 'block', file: file.path, line: w.first.n, end, lines: minLines, copyOf: copy };
          findings.push(f);
          open = { f, next: i + 1 };
        }
      }
    }
    result.findings = findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
    return result;
  } catch {
    return result;
  }
}

/**
 * The gate file's "Duplicated code" section, or '' when the mode is off or nothing was compared.
 * Requires: result anything. Never throws.
 */
export function renderDuplicates(result: unknown): string {
  try {
    if (!isPlain(result) || (result.mode !== 'flag' && result.mode !== 'block') || !(typeof result.files === 'number' && result.files > 0)) return '';
    const rows = (Array.isArray(result.findings) ? result.findings : []).filter(isPlain).map((f) =>
      `- ${f.blocking ? 'BLOCKING' : 'warning'} \`duplicated-block\` ${f.file}:${f.line}-${f.end} (${f.lines} meaningful lines) repeats ${dig(f, 'copyOf', 'file')}:${dig(f, 'copyOf', 'line')}. Reuse or move the shared code instead of copying it.`);
    const head = `Mode \`${result.mode}\`, runs of ${result.minLines} or more meaningful added lines, against ${result.files} source file(s).`;
    return ['## Duplicated code', '', head, '', rows.length ? rows.join('\n') : 'No added run repeats code already in the repository.'].join('\n');
  } catch {
    return '';
  }
}

/**
 * Whether the diff adds lines to a file the duplication check reads: the gate reads the repository only then.
 * Requires: diff a unified diff, cfg anything. Ensures: false when the mode is off; never throws.
 */
export function duplicationApplies(diff: unknown, cfg: unknown): boolean {
  try {
    const changed = parseDiff(typeof diff === 'string' ? diff : '').filter((f) => f.added.length).map((f) => f.path);
    return duplicationSourcePaths(changed, cfg).length > 0;
  } catch {
    return false;
  }
}
