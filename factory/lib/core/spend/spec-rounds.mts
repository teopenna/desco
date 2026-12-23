// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Spec check records, and the gaps found in each spec round.
// Callers import from core.mts, not from here.
import { countable, isCount, isOneOf, isPlain } from '../values.mts';
import { listOf } from './shared.mts';

const SPEC_CHECK_RESULTS = ['clear', 'revise', 'ask'] as const;

/** One job.specCheckRounds record. */
export interface SpecCheckRecord {
  round: number;
  result: typeof SPEC_CHECK_RESULTS[number];
  questions: number;
  gaps: number;
  reopened: number;
  at: string;
}

/**
 * The job.specCheckRounds record for one accepted spec check, `{ round, result, questions, gaps, reopened, at }`, or
 * null. A clear round counts 0 of each, whatever `grill` and `open` hold. Revise and ask count the questions and gaps
 * among parseGrill's items (`grill.items`) and the string ids of `open` (earlierGapAnswers' open, the earlier items
 * the file marks no). Pure; never throws, and a throw while reading gives null; takes its argument whole.
 * arg: { round, result, grill, open, at }
 */
export function specCheckRecord(arg: unknown): SpecCheckRecord | null {
  try {
    if (!isPlain(arg)) return null;
    const { round, result, grill, open, at } = arg;
    if (!countable(round) || !isOneOf(SPEC_CHECK_RESULTS, result) || typeof at !== 'string') return null;
    if (result === 'clear') return { round, result, questions: 0, gaps: 0, reopened: 0, at };
    const items = isPlain(grill) ? grill.items : undefined;
    const sections = listOf(items).filter(isPlain).map((it) => it.section);
    const count = (section: string): number => sections.filter((s) => s === section).length;
    const reopened = listOf(open).filter((id) => typeof id === 'string').length;
    return { round, result, questions: count('question'), gaps: count('gap'), reopened, at };
  } catch {
    return null;
  }
}

// A stored spec check record whose round, result and counts can be read.
const readableSpecCheck = (r: unknown): r is Record<string, unknown> & Pick<SpecCheckRecord, 'round' | 'questions' | 'gaps' | 'reopened'> => isPlain(r) && countable(r.round) && isOneOf(SPEC_CHECK_RESULTS, r.result)
  && [r.questions, r.gaps, r.reopened].every(isCount);

/** The spec checks of one spec round number, across jobs. */
export interface SpecRoundGaps {
  round: number;
  rounds: number;
  found: number;
  newFound: number;
  meanFound: number;
  meanNewFound: number;
}

/**
 * How many questions and gaps the spec checks raised, per spec round number, from every job's specCheckRounds:
 * `{ jobs, rounds, byRound: [{ round, rounds, found, newFound, meanFound, meanNewFound }] }`, rounds ascending.
 * `found` sums questions + gaps; `newFound` sums each record's found minus its reopened earlier items, never below 0.
 * Unreadable records are skipped; jobs counts the jobs with a readable one. Never throws: a throw gives no records.
 */
export function gapsPerSpecRound(jobs: unknown): { jobs: number; rounds: number; byRound: SpecRoundGaps[] } {
  const none = (): { jobs: number; rounds: number; byRound: SpecRoundGaps[] } => ({ jobs: 0, rounds: 0, byRound: [] });
  try {
    if (!Array.isArray(jobs)) return none();
    const byRound = new Map<number, { round: number; rounds: number; found: number; newFound: number }>();
    let withRecords = 0;
    let rounds = 0;
    for (const job of listOf(jobs)) {
      if (!isPlain(job)) continue;
      const list = job.specCheckRounds;
      const records = listOf(list).filter(readableSpecCheck);
      if (records.length) withRecords += 1;
      for (const { round, questions, gaps, reopened } of records) {
        rounds += 1;
        const entry = byRound.get(round) ?? { round, rounds: 0, found: 0, newFound: 0 };
        entry.rounds += 1;
        entry.found += questions + gaps;
        entry.newFound += Math.max(0, questions + gaps - reopened);
        byRound.set(round, entry);
      }
    }
    const entries = [...byRound.values()].sort((a, b) => a.round - b.round);
    return { jobs: withRecords, rounds, byRound: entries.map((e) => ({ ...e, meanFound: e.found / e.rounds, meanNewFound: e.newFound / e.rounds })) };
  } catch {
    return none();
  }
}
