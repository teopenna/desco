// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Code growth across merged jobs, by month.
// Callers import from core.mts, not from here.
import { isCount, isPlain } from '../values.mts';
import { listOf } from './shared.mts';
import { SLOPPY_MONTHS_MAX, creationMonth } from './sloppy-work.mts';
import { growthOf } from './growth.mts';
import type { Growth } from './growth.mts';

// A time job.mjs could have written: exactly its own toISOString().
const isOwnTime = (at: unknown): at is string => creationMonth(at) !== null;

/** The repository's size at one merge. */
export interface RepoSizeAt {
  at: string;
  lines: number;
  files: number;
}

/** `{ at, lines, files }` of a usable job.repoSize, else null. */
function usableRepoSize(size: unknown): RepoSizeAt | null {
  if (!isPlain(size)) return null;
  const { commit, files, lines, binary, at } = size;
  return typeof commit === 'string' && isCount(files) && isCount(lines) && isCount(binary) && isOwnTime(at) ? { at, lines, files } : null;
}

/** When a job merged: the `at` of its last merged history entry, else its repoSize's `at`, each only when an ISO time; else null. */
function mergeTime({ history, repoSize }: { history: unknown; repoSize: unknown }): string | null {
  let entry: Record<string, unknown> | null = null;
  for (const h of listOf(history)) if (isPlain(h) && h.stage === 'merged') entry = h;
  if (entry && isOwnTime(entry.at)) return entry.at;
  return isPlain(repoSize) && isOwnTime(repoSize.at) ? repoSize.at : null;
}

/** The growth of the jobs merged in one UTC month. */
export interface MonthGrowth {
  month: string;
  merged: number;
  measured: number;
  net: number;
  netPerJob: number | null;
  repoLines: number | null;
  repoDelta: number | null;
  outsideNet: number | null;
}

/** growthStats' answer. */
export interface GrowthStats {
  merged: number;
  measured: number;
  estimated: number;
  added: number;
  removed: number;
  net: number;
  netPerJob: number | null;
  over: { id: unknown; estimate: Growth['estimate']; actual: Growth['actual']; factor: number | null; excess: number | null }[];
  repo: { first: RepoSizeAt | null; last: RepoSizeAt | null };
  byMonth: MonthGrowth[];
  undated: number;
  dropped: number;
}

// One merged job as growthStats reads it.
interface MergedGrowth {
  id: unknown;
  growth: Growth;
  at: string | null;
  size: RepoSizeAt | null;
}

/**
 * Code growth over the merged jobs: totals of their last gates' counts, netPerJob over the measured ones, the jobs over
 * their estimate (newest merge first), the repository's size at the first and last measured merge, and per UTC month of
 * merge (at most SLOPPY_MONTHS_MAX, no gaps) the jobs' net beside the repository's own growth since the nearest earlier
 * measured month. undated and dropped count merged jobs with no merge time, or older than the window; both still count
 * in every total. Never throws: a throw while reading a job gives the empty result.
 */
export function growthStats(jobs: unknown, rules: unknown): GrowthStats {
  const empty = (): GrowthStats => ({ merged: 0, measured: 0, estimated: 0, added: 0, removed: 0, net: 0, netPerJob: null, over: [], repo: { first: null, last: null }, byMonth: [], undated: 0, dropped: 0 });
  try {
    if (!Array.isArray(jobs)) return empty();
    // Each field is read once, here, so a getter's throw reaches this catch and everything after works on snapshots.
    const snapshots = listOf(jobs).filter(isPlain).map((job) => ({ id: job.id, stage: job.stage, history: job.history, estimate: job.estimate, lastGate: job.lastGate, repoSize: job.repoSize }));
    const merged: MergedGrowth[] = snapshots.filter((s) => s.stage === 'merged')
      .map((s) => ({ id: s.id, growth: growthOf(s, rules), at: mergeTime(s), size: usableRepoSize(s.repoSize) }));
    const sum = (list: readonly MergedGrowth[]): { measured: number; net: number; netPerJob: number | null } => {
      const measured = list.flatMap((m) => (m.growth.actual ? [m.growth.actual] : []));
      const net = measured.reduce((n, a) => n + a.net, 0);
      return { measured: measured.length, net, netPerJob: measured.length ? net / measured.length : null };
    };
    const total = sum(merged);
    const actuals = merged.flatMap((m) => (m.growth.actual ? [m.growth.actual] : []));
    const newestFirst = (a: MergedGrowth, b: MergedGrowth): number => Number(a.at === null) - Number(b.at === null) || (a.at === null || b.at === null || a.at === b.at ? 0 : a.at < b.at ? 1 : -1);
    const over = merged.filter((m) => m.growth.verdict === 'over').sort(newestFirst)
      .map(({ id, growth: { estimate, actual, factor, excess } }) => ({ id, estimate, actual, factor, excess }));
    const sizes = merged.flatMap((m) => (m.size ? [m.size] : [])).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const stats: GrowthStats = {
      merged: merged.length,
      measured: total.measured,
      estimated: merged.filter((m) => m.growth.estimate).length,
      added: actuals.reduce((n, a) => n + a.added, 0),
      removed: actuals.reduce((n, a) => n + a.removed, 0),
      net: total.net,
      netPerJob: total.netPerJob,
      over,
      repo: { first: sizes[0] ?? null, last: sizes.at(-1) ?? null },
      byMonth: [],
      undated: merged.filter((m) => m.at === null).length,
      dropped: 0,
    };
    const dated = merged.flatMap((m) => (m.at === null ? [] : [{ ...m, at: m.at }]));
    if (!dated.length) return stats;
    const index = (at: string): number => Number(at.slice(0, 4)) * 12 + Number(at.slice(5, 7)) - 1;
    const spell = (i: number): string => `${String(Math.floor(i / 12)).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}`;
    const indices = dated.map((m) => index(m.at));
    const last = indices.reduce((a, b) => Math.max(a, b));
    const first = Math.max(indices.reduce((a, b) => Math.min(a, b)), last - SLOPPY_MONTHS_MAX + 1);
    const groups = new Map<string, MergedGrowth[]>();
    for (let i = first; i <= last; i++) groups.set(spell(i), []);
    for (const m of dated) {
      const group = groups.get(m.at.slice(0, 7));
      if (group) group.push(m);
      else stats.dropped += 1;
    }
    stats.byMonth = [...groups].map(([month, group]): MonthGrowth => {
      // The month's last measurement: the latest `at`, and of equal ones the later in input order.
      const latest = group.reduce<RepoSizeAt | null>((best, m) => (m.size && (!best || m.size.at >= best.at) ? m.size : best), null);
      return { month, merged: group.length, ...sum(group), repoLines: latest ? latest.lines : null, repoDelta: null, outsideNet: null };
    });
    // Each measured month against the nearest earlier measured one; outsideNet is the growth no merged job's net explains.
    let before = -1;
    let beforeLines = 0;
    stats.byMonth.forEach((entry, i) => {
      if (entry.repoLines === null) return;
      if (before >= 0) {
        entry.repoDelta = entry.repoLines - beforeLines;
        entry.outsideNet = entry.repoDelta - stats.byMonth.slice(before + 1, i + 1).reduce((n, e) => n + e.net, 0);
      }
      before = i;
      beforeLines = entry.repoLines;
    });
    return stats;
  } catch {
    return empty();
  }
}
