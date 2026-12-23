// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { DEFAULT_CONFIG } from '../config/index.mts';
import { countable, isPlain } from '../values.mts';
import { fenced } from '../markdown.mts';
import { probe } from './probe.mts';
import type { Probe } from './probe.mts';

// ---------------------------------------------------------------- spec size (#471)

const SIZE_KEYS = ['budget', 'ceiling'] as const;

/** The spec size limits, in bytes of UTF-8. */
export interface SpecSizeLimits {
  budget: number;
  ceiling: number;
}

/**
 * The spec size limits of the config, in bytes of UTF-8.
 * Requires: cfg anything.
 * Ensures: returns `{ budget, ceiling }`: cfg.specSize's own positive safe integers, else DEFAULT_CONFIG's (32000 and
 * 64000); a ceiling below the budget is raised to it. Never throws.
 */
export function specSizeLimits(cfg: unknown): SpecSizeLimits {
  const own: Record<string, unknown> = isPlain(cfg) && isPlain(cfg.specSize) ? cfg.specSize : {};
  // countable: a positive safe integer.
  const read = (k: typeof SIZE_KEYS[number]): number => {
    const v = own[k];
    return countable(v) ? v : DEFAULT_CONFIG.specSize[k];
  };
  const budget = read('budget');
  return { budget, ceiling: Math.max(budget, read('ceiling')) };
}

/**
 * The problems of cfg.specSize, for the config check.
 * Ensures: [] when cfg is not a plain object, specSize is undefined, or it is a plain object whose budget and ceiling
 * are each absent or a positive safe integer with the ceiling not below the budget; else one string per problem.
 * Never throws.
 */
export function specSizeConfigProblems(cfg: unknown): string[] {
  if (!isPlain(cfg) || cfg.specSize === undefined) return [];
  const size = cfg.specSize;
  if (!isPlain(size)) return ['specSize must be an object with budget and ceiling in bytes.'];
  const problems = SIZE_KEYS.filter((k) => size[k] !== undefined && !countable(size[k]))
    .map((k) => `specSize.${k} must be a positive whole number of bytes (it is ${JSON.stringify(size[k]).replace(LINE_BREAKERS, ' ')}).`);
  const { budget, ceiling } = size;
  if (!problems.length && typeof budget === 'number' && typeof ceiling === 'number' && Number.isSafeInteger(budget) && Number.isSafeInteger(ceiling) && ceiling < budget) problems.push(`specSize.ceiling (${ceiling}) must not be below specSize.budget (${budget}).`);
  return problems;
}

/** One `## ` section of a spec and its size in bytes of UTF-8. */
export interface SpecSizeSection {
  title: string;
  bytes: number;
}

/** What specSize gives. */
export interface SpecSize extends SpecSizeLimits {
  bytes: number;
  over: boolean;
  sections: SpecSizeSection[];
  problems: Probe[];
}

/**
 * How big a spec is against the size limits, and where its bytes are, for spec-done (#471). Every later stage reads the
 * spec whole, so its size is paid again by the spec check, the builder and each reviewer.
 * Requires: spec the text of spec.md; cfg the config.
 * Ensures: returns `{ bytes, budget, ceiling, over, sections, problems }`. bytes counts UTF-8. over is true when bytes
 * exceed the budget. sections lists each `## ` section (text before the first is `(top)`) as `{ title, bytes }`, largest
 * first, ties in document order. problems holds one `spec-over-ceiling` probe when bytes exceed the ceiling, naming
 * the largest sections, else none. A non-string spec gives bytes 0 and no problems. Never throws.
 */
export function specSize(spec: unknown, cfg: unknown): SpecSize {
  const { budget, ceiling } = specSizeLimits(cfg);
  if (typeof spec !== 'string') return { bytes: 0, budget, ceiling, over: false, sections: [], problems: [] };
  const sections: (SpecSizeSection & { at: number })[] = [];
  let current = { title: '(top)', bytes: 0, at: 0 };
  for (const l of fenced(spec, true)) {
    const m = !l.inFence && /^## +(.+?)\s*$/.exec(l.line);
    if (m) {
      sections.push(current);
      // Group 1 always takes part in a match.
      current = { title: m[1] ?? '', bytes: 0, at: sections.length };
    }
    current.bytes += Buffer.byteLength(l.line, 'utf8') + 1;
  }
  sections.push(current);
  const bytes = Buffer.byteLength(spec, 'utf8');
  const ranked = sections.filter((s) => s.bytes > 0).sort((a, b) => b.bytes - a.bytes || a.at - b.at).map(({ title, bytes: n }) => ({ title, bytes: n }));
  const largest = ranked.slice(0, 3).map((s) => `${s.title} ${s.bytes}`).join(', ');
  const problems = bytes > ceiling
    ? [probe('spec-over-ceiling', `spec.md is ${bytes} bytes, over the ${ceiling}-byte ceiling (specSize.ceiling; the budget is ${budget}). Every later stage reads it whole. Cut it: state each criterion and decision once, do not restate the issue, the design or code the context pack shows, and keep probes and tables to the rows a criterion needs. Largest sections: ${largest}.`)]
    : [];
  return { bytes, budget, ceiling, over: bytes > budget, sections: ranked, problems };
}
