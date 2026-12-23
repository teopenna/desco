// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { diff3Blocks } from './conflict-blocks.mts';

/** The tracked files that show a checkout is the factory's own repository: install.mjs never copies them into a project. */
export const BENCH_MARKERS: readonly string[] = Object.freeze(['install.mjs', 'bench/run.mts', 'bench/bench.mts', 'bench/adapter/index.mts', 'bench/floor.json']);
export const BENCH_OUTPUTS: readonly string[] = Object.freeze(['bench/SCORECARD.md', 'bench/scorecard.json']);
/** The bench the gate reruns on a merged tree: fixed, with no arguments, so it never passes --advance-replay. */
export const BENCH_COMMAND: Readonly<{ script: string; timeoutMs: number }> = Object.freeze({ script: 'bench/run.mts', timeoutMs: 300_000 });
/** The README headline line that headline() in bench/bench.mts renders; test/bench.test.mts pins that they agree. */
export const BENCH_HEADLINE = /^Planted problems detected: \d+ of \d+; false positives: \d+ of \d+; replay findings: \d+$/;

/** One README conflict block that holds only the benchmark headline: each side's line, and the base's when it had one. */
export interface HeadlineBlock {
  start: number;
  end: number;
  ours: string;
  base: string | null;
  theirs: string;
}

/** What resolveHeadline gives: the headline blocks, or why the file is not a headline-only conflict. */
export type HeadlineResolution = { ok: true; how: 'headline'; blocks: HeadlineBlock[] } | { ok: false; reason: string };

/**
 * A README conflict whose every diff3 block holds only the benchmark headline: one BENCH_HEADLINE line on each side,
 * and an empty base section or one such line. The gate replaces each block once the bench has rerun.
 */
export function resolveHeadline(text: unknown): HeadlineResolution {
  if (typeof text !== 'string') return { ok: false, reason: 'the file cannot be read as UTF-8 text' };
  const parsed = diff3Blocks(text);
  if ('reason' in parsed) return { ok: false, reason: parsed.reason };
  // A section's one headline line, or null when it holds anything else.
  const one = (section: readonly string[]): string | null => {
    const [only] = section;
    return section.length === 1 && only !== undefined && BENCH_HEADLINE.test(only) ? only : null;
  };
  const blocks: HeadlineBlock[] = [];
  for (const b of parsed.blocks) {
    const [ours, base, theirs] = [one(b.ours), one(b.base), one(b.theirs)];
    if (ours === null || theirs === null || (b.base.length && base === null)) return { ok: false, reason: 'a conflict block holds a line other than the benchmark headline' };
    blocks.push({ start: b.start, end: b.end, ours, base, theirs });
  }
  return { ok: true, how: 'headline', blocks };
}
