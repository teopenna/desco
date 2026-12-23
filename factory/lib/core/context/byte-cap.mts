// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { isCount, isPlain } from '../values.mts';

/** `{ limit, line }`: the cap cfg[key].maxBytes sets (fallback when it is not a whole number of 0 or more), and the Size cap line that says so. */
export function byteCap(cfg: unknown, key: string, fallback: number): { limit: number; line: string } {
  const section = isPlain(cfg) ? cfg[key] : undefined;
  const raw = isPlain(section) ? section.maxBytes : undefined;
  if (isCount(raw)) return { limit: raw, line: `Size cap: ${raw} bytes (\`${key}.maxBytes\`).` };
  return { limit: fallback, line: `Size cap: ${fallback} bytes (the default: \`${key}.maxBytes\` is not a whole number of 0 or more).` };
}
