// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// The size budget a job is held to at approval.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { countable, isCount, isPlain } from '../values.mts';
import { growthOf } from './growth.mts';

// ---------------------------------------------------------------- a size budget at approval (#510)

/** cfg.growth.budget when it is a whole number of 1 or more, else null (the budget is off). Never throws. */
export function sizeBudget(cfg: unknown): number | null {
  try {
    const budget = isPlain(cfg) && isPlain(cfg.growth) ? cfg.growth.budget : null;
    return countable(budget) ? budget : null;
  } catch {
    return null;
  }
}

/**
 * The problems of cfg.growth.budget, for the config check: [] when it is absent, null or a whole number of 1 or more;
 * one string otherwise. Never throws.
 */
export function growthConfigProblems(cfg: unknown): string[] {
  try {
    if (!isPlain(cfg) || !isPlain(cfg.growth) || cfg.growth.budget === undefined || cfg.growth.budget === null) return [];
    return sizeBudget(cfg) === null ? [`growth.budget must be null or a whole number of lines, 1 or more (it is ${JSON.stringify(cfg.growth.budget)}).`] : [];
  } catch {
    return ['growth.budget cannot be read.'];
  }
}

/**
 * Why growth.budget sends a job to a human at approval, or null (#510). `size` is repoSizeFrom's count of the tree at
 * the job's gated head. Null when the budget is off, when the job adds no net lines by its last gate's count (shrinking
 * is always welcome), or when the size is within the budget. A budget that is on with no usable size gives a reason,
 * so an unmeasured repository fails closed. Pure; never throws.
 */
export function sizeBudgetReason({ job, size }: { job?: unknown; size?: unknown } = {}, cfg: unknown = DEFAULT_CONFIG): string | null {
  const budget = sizeBudget(cfg);
  if (budget === null) return null;
  try {
    const net = growthOf(job, null).actual?.net ?? null;
    if (net !== null && net <= 0) return null;
    const lines = isPlain(size) && isCount(size.lines) ? size.lines : null;
    if (lines === null) return `The repository's size at this job's head could not be measured, so growth.budget (${budget} lines) was not checked`;
    if (lines <= budget) return null;
    const adds = net === null ? 'its net lines could not be read' : `this job adds ${net} net`;
    return `The merge brings the repository to ${lines} lines, over growth.budget (${budget}); ${adds}. Approve it and raise growth.budget with the reason, or send it back for a smaller change`;
  } catch {
    return `growth.budget (${budget} lines) could not be checked`;
  }
}
