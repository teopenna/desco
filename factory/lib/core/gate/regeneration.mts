// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';
import { nonEmpty } from './base-conflict.mts';
import { BENCH_COMMAND, BENCH_HEADLINE, BENCH_OUTPUTS, resolveHeadline } from './bench-headline.mts';
import type { RenderedFile, StaleHeadline } from './base-conflict.mts';
import type { HeadlineBlock } from './bench-headline.mts';

const sameBlocks = (a: readonly HeadlineBlock[], b: unknown): boolean => Array.isArray(b) && a.length === b.length
  && a.every((x, i) => {
    const y: unknown = b[i];
    return isPlain(y) && (['start', 'end', 'ours', 'base', 'theirs'] as const).every((k) => x[k] === y[k]);
  });

/** A file record of a resolution, as completeRegeneration reads and returns it: any record with a non-empty path. */
export type FileRecord = Record<string, unknown> & { path: string };

/** What completeRegeneration gives: the README text to write, the paths to stage and the completed records, or why not. */
export type Regeneration =
  | { ok: true; headline: string; writes: { path: string; text: string }[]; stage: string[]; files: FileRecord[] }
  | { ok: false; reason: string };

const isFileRecord = (f: unknown): f is FileRecord => isPlain(f) && nonEmpty(f.path);

/**
 * After the gate ran BENCH_COMMAND on the merged tree: the README text to write, the paths to stage and the completed
 * file records, or { ok: false, reason }. `facts` holds the regenerated `scorecard` text, README's current text
 * (`readme`), the BENCH_OUTPUTS that exist (`outputs`) and the paths the worktree changed (`changed`). README's headline
 * blocks, and any stale headline line outside them, become the fresh headline; every other byte is kept. Never throws.
 */
export function completeRegeneration(resolution: unknown, facts: unknown): Regeneration {
  const no = (reason: string): Regeneration => ({ ok: false, reason });
  const files: unknown = isPlain(resolution) ? resolution.files : undefined;
  if (!Array.isArray(files) || !files.every(isFileRecord)) return no('the resolution cannot be read');
  const given: Record<string, unknown> = isPlain(facts) ? facts : {};
  const { scorecard, readme, outputs, changed } = given;
  if (typeof scorecard !== 'string') return no('the regenerated bench/SCORECARD.md cannot be read');
  const found = scorecard.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => BENCH_HEADLINE.test(l));
  const [headline] = found;
  if (found.length !== 1 || headline === undefined) return no('the regenerated bench/SCORECARD.md does not hold exactly one benchmark headline line');
  const written: unknown[] = Array.isArray(outputs) ? outputs : [];
  const missing = BENCH_OUTPUTS.find((p) => !written.includes(p));
  if (missing) return no(`the bench did not write ${missing}`);
  if (!Array.isArray(changed) || !changed.every((p): p is string => typeof p === 'string')) return no('what the bench changed cannot be read');
  const paths = files.map((f) => f.path);
  const stray = changed.find((p) => !paths.includes(p) && !BENCH_OUTPUTS.includes(p));
  if (stray !== undefined) return no(`the bench changed a file it does not generate: ${stray}`);
  const record = files.find((f) => f.how === 'headline');
  // The headline blocks README holds now; the same as the record's, start and end included, or the bench moved them.
  let blocks: HeadlineBlock[] = [];
  if (record) {
    if (typeof readme !== 'string') return no('README.md cannot be read');
    const now = resolveHeadline(readme);
    if (!(now.ok && sameBlocks(now.blocks, record.blocks))) return no('README.md changed while the bench ran');
    blocks = now.blocks;
  }

  const rewritten: StaleHeadline[] = [];
  let text = readme;
  if (typeof readme === 'string') {
    const lines = readme.split('\n');
    const cr = (line: string): string => (line.endsWith('\r') ? '\r' : '');
    const out: string[] = [];
    for (let i = 0, b = 0; i < lines.length; i++) {
      const block = b < blocks.length ? blocks[b] : undefined;
      if (block && i + 1 === block.start) {
        out.push(headline + cr(lines[block.end - 1] ?? ''));
        i = block.end - 1;
        b++;
        continue;
      }
      const line = lines[i] ?? '';
      const bare = line.slice(0, line.length - cr(line).length);
      const stale = BENCH_HEADLINE.test(bare) && bare !== headline;
      if (stale) rewritten.push({ line: i + 1, was: bare });
      out.push(stale ? headline + cr(line) : line);
    }
    text = out.join('\n');
  }
  const changedReadme = typeof readme === 'string' && typeof text === 'string' && text !== readme ? text : null;
  const added = BENCH_OUTPUTS.filter((p) => !paths.includes(p));
  const completed = files.map((f) => (f.how === 'regenerate' ? { ...f, conflicted: true } : f.how === 'headline' ? { ...f, rewritten, headline } : f));
  const readmeRecord = !record && rewritten.length ? [{ path: 'README.md', kind: 'readme-headline', how: 'headline', blocks: [], rewritten, headline }] : [];
  return {
    ok: true, headline, writes: changedReadme !== null ? [{ path: 'README.md', text: changedReadme }] : [],
    stage: [...paths, ...added, ...(changedReadme !== null && !paths.includes('README.md') ? ['README.md'] : [])],
    files: [...completed, ...added.map((path) => ({ path, kind: 'bench-scorecard', how: 'regenerate', conflicted: false })), ...readmeRecord],
  };
}

// For benchFailure: the line that names the error, and the lines that never do (Node's banner, stack frames).
const BENCH_ERROR = /^[A-Za-z]*Error\b[^:\n]*: /;
const NODE_BANNER = /^Node\.js v\d/;
const STACK_FRAME = /^\s+at /;

/** Why BENCH_COMMAND failed, for the gate file, from what execFileSync threw. Never throws. */
export function benchFailure(e: unknown): string {
  const x = isPlain(e) ? e : {};
  const clean = (s: string): string => s.trim().replace(/`/g, '').slice(0, 200);
  if (x.code === 'ETIMEDOUT') return `regenerating the bench timed out after ${BENCH_COMMAND.timeoutMs / 1000} s`;
  if (Number.isInteger(x.status)) {
    const lines = (s: unknown): string[] => (typeof s === 'string' ? s.split('\n').map((l) => l.replace(/\r$/, '')) : []);
    const [out, err] = [lines(x.stdout), lines(x.stderr)];
    const line = err.findLast((l) => BENCH_ERROR.test(l)) ?? [...out, ...err].findLast((l) => /\S/.test(l) && !NODE_BANNER.test(l) && !STACK_FRAME.test(l));
    const why = line === undefined ? '' : clean(line);
    return `regenerating the bench failed (exit ${x.status})${why ? `: ${why}` : ''}`;
  }
  if (nonEmpty(x.code)) return `regenerating the bench could not run (${clean(x.code)})`;
  if (nonEmpty(x.signal)) return `regenerating the bench was stopped by ${clean(x.signal)}`;
  return 'regenerating the bench could not run (error)';
}

/** The gate file section that lists what the gate resolved: each import block, regenerated file and replaced headline. */
export function renderResolvedConflicts(files: readonly RenderedFile[]): string {
  const plain = (s: unknown): string => String(s).replace(/`/g, '');
  const names = (list: readonly string[]): string => (list.length ? list.map((n) => `\`${plain(n)}\``).join(', ') : 'nothing');
  const lines = files.flatMap((f) => {
    const at = `- \`${plain(f.path)}\``;
    if (f.how === 'regenerate') return [`${at} (${plain(f.kind)}): ${f.conflicted === false ? 'did not conflict' : 'conflicted'}; regenerated by \`node ${BENCH_COMMAND.script}\` on the merged code.`];
    if (f.how === 'headline') {
      const fresh = `replaced with the regenerated headline \`${plain(f.headline)}\`.`;
      return [
        ...f.blocks.map((b) => `${at}, lines ${b.start}-${b.end} (${plain(f.kind)}): the branch had \`${plain(b.ours)}\`; the base had \`${plain(b.theirs)}\`; ${fresh}`),
        ...f.rewritten.map((w) => `${at}, line ${w.line} (${plain(f.kind)}): did not conflict; the stale headline \`${plain(w.was)}\` was ${fresh}`),
      ];
    }
    return f.blocks.map((b) => `${at}, lines ${b.start}-${b.end} (${f.kind}, the import at line ${b.statement}): the branch added ${names(b.ours)}; the base added ${names(b.theirs)}; resolved to ${names(b.resolved)}.`);
  });
  return `## Base conflicts the gate resolved\n\n${lines.join('\n')}`;
}
