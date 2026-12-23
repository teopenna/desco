// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { countable, dig, filled, isPlain } from '../values.mts';

/** The most jobs one retro reads, unless memory.retroBatch is larger. Not a config key. */
const RETRO_BATCH_CAP = 15;

/** Finished jobs that wait before a retro is offered: memory.retroBatch when it is a whole number of 1 or more, else 10. */
const retroBatchSize = (cfg: unknown): number => {
  try {
    const n = dig(cfg, 'memory', 'retroBatch');
    return countable(n) ? n : 10;
  } catch {
    return 10;
  }
};

/** Ids of the jobs waiting to be learned, in the order given, each once. Empty when reading the jobs throws. */
const pendingJobIds = (jobs: unknown): string[] => {
  try {
    if (!Array.isArray(jobs)) return [];
    const list: readonly unknown[] = jobs;
    const ids = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      const job = list[i];
      if (isPlain(job) && job.learn === 'pending' && filled(job.id)) ids.add(job.id);
    }
    return [...ids];
  } catch {
    return [];
  }
};

/** Whether the retro is offered now, and over which jobs (retroBatch). */
export interface RetroBatch {
  ids: string[];
  pending: number;
  size: number;
  cap: number;
  due: boolean;
}

/**
 * Whether the retro over finished jobs is offered now, and over which: due once `memory.retroBatch` jobs wait to be
 * learned, or at once when `force` is true and any wait. The batch is the first `cap` of them in the order given
 * (oldest first, as listJobs sorts), `cap` being the larger of the size and 15; the rest wait for the next batch.
 * Never throws.
 */
export function retroBatch(jobs: unknown, cfg: unknown = DEFAULT_CONFIG, force: unknown = false): RetroBatch {
  const size = retroBatchSize(cfg);
  const cap = Math.max(size, RETRO_BATCH_CAP);
  const pending = pendingJobIds(jobs);
  return { ids: pending.slice(0, cap), pending: pending.length, size, cap, due: pending.length >= 1 && (force === true || pending.length >= size) };
}
