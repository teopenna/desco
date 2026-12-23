// Part of factory/lib/core.mts: the grill area (#578), whose public names grill/index.mts lists.
// The spec rounds that still count as earlier, and the items of their spec check files.
// Callers import from core.mts, not from here.
import { ascendingUnique, countable, isPlain } from '../values.mts';
import { grillItemId, parseGrill } from '../grill-file.mts';
import type { GrillSection } from '../grill-file.mts';

// ---------------------------------------------------------------- the spec check's recommended answers

/**
 * The spec rounds whose grill file still counts as earlier: the round of every job.specSignatures record below
 * job.specRound, deduplicated and ascending. The stall brake reads the same records, so the two always agree.
 * Pure; never throws; [] for anything unreadable.
 */
export function countedSpecRounds(job: unknown): number[] {
  try {
    if (!isPlain(job) || !countable(job.specRound) || !Array.isArray(job.specSignatures)) return [];
    const below = job.specRound;
    const records: readonly unknown[] = job.specSignatures;
    return ascendingUnique(records.filter(isPlain).map((s) => s.round).filter((r): r is number => countable(r) && r < below));
  } catch {
    return [];
  }
}

/** One item of an earlier round's grill file, with its id and where it came from. */
export interface EarlierGrillItem {
  id: string | null;
  round: number;
  file: string;
  section: GrillSection;
  n: number;
  quote: string;
  needsHuman: boolean | null;
  repeats: boolean | null;
}

/** What earlierGrillItems gives: the counted rounds, their items, and the rounds whose file could not be read. */
export interface EarlierGrillItems {
  rounds: number[];
  items: EarlierGrillItem[];
  unreadable: number[];
}

/**
 * Every item of every round countedSpecRounds(job) names, with its id. `texts` maps a round to its grill-<r>.md text
 * (own keys only); a counted round without a string goes in `unreadable`. Pure; never throws.
 */
export function earlierGrillItems(job: unknown, texts: unknown): EarlierGrillItems {
  try {
    const rounds = countedSpecRounds(job);
    const items: EarlierGrillItem[] = [];
    const unreadable: number[] = [];
    for (const round of rounds) {
      const text = isPlain(texts) && Object.hasOwn(texts, round) ? texts[round] : null;
      if (typeof text !== 'string') {
        unreadable.push(round);
        continue;
      }
      for (const { section, n, quote, needsHuman, repeats } of parseGrill(text).items) {
        items.push({ id: grillItemId({ round, section, n }), round, file: `grill-${round}.md`, section, n, quote, needsHuman, repeats });
      }
    }
    return { rounds, items, unreadable };
  } catch {
    return { rounds: [], items: [], unreadable: [] };
  }
}
