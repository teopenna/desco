// Part of factory/lib/core.mts: the grill area (#578), whose public names grill/index.mts lists.
// builder-gaps.md: the gaps of a spec check that the builder closes while building.
// Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';

/**
 * builder-gaps.md (#399): the gaps of spec check round `round` that the builder closes while building, each with its id
 * (G<round>.<n>) and the item's text as the spec check wrote it. Pure; never throws.
 */
export function renderBuilderGaps(grill: unknown, round: unknown): string {
  const all: readonly unknown[] = isPlain(grill) && Array.isArray(grill.items) ? grill.items : [];
  const items = all.filter((it): it is Record<string, unknown> => isPlain(it) && it.section === 'gap');
  const lines = [
    '# Gaps the builder closes',
    '',
    `The spec check (grill-${round}.md) found only gaps that change no interface, data shape or decision, so the job went to build instead of another spec round. Close each one while you build, as its recommendation says. In your build note, name each gap's id and say how you closed it, or why you recorded it as a known gap instead.`,
  ];
  for (const it of items) lines.push('', `## G${round}.${it.n}`, '', String(it.quote ?? '').trim());
  return `${lines.join('\n')}\n`;
}
