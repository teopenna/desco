// Part of factory/lib/core.mts: the grill area (#578), whose public names grill/index.mts lists.
// Why the factory may not accept a spec check's recommendations itself.
// Callers import from core.mts, not from here.
import { matchesAny } from '../paths.mts';
import { isPlain } from '../values.mts';
import { autoAnswerCount } from '../history.mts';
import { MARKS, grillFormatProblems } from '../grill-file.mts';
import { planReviewAhead } from '../plan-review.mts';
import type { Config } from '../config-types.mts';
import type { ParsedGrill } from '../grill-file.mts';
import type { Job } from '../types.mts';

/** Why the factory may not accept a spec check's recommendations itself, and the protected-path reasons it waived. */
export interface AutoAnswerHold {
  held: string[];
  waived: string[];
}

/**
 * Why the factory may not accept this spec check's recommendations itself: `held`, empty when it may. A protected path
 * does not hold while a plan review is ahead (a human reads the plan before the job builds); it goes to `waived` instead.
 * A job whose stored plan.frontPage lists a front-page file always holds, even while a plan review is ahead.
 */
export function autoAnswerHeld(job: Job, cfg: Config, grill: Partial<ParsedGrill>, files: readonly string[] | null = null): AutoAnswerHold {
  const held: string[] = [];
  const waived: string[] = [];
  const plan = job.plan;
  const stored: readonly unknown[] = isPlain(plan) && Array.isArray(plan.frontPage) ? plan.frontPage : [];
  const frontPage = stored.filter((p): p is string => typeof p === 'string' && p !== '');
  if (frontPage.length) held.push(`this docs job changes the front page (${frontPage.join(', ')}), so a human answers its spec check`);
  const guard = planReviewAhead(job, cfg) ? waived : held;
  const max = cfg.maxAutoAnswers;
  const done = autoAnswerCount(job);
  if (!(max > 0)) held.push('automatic answers are off (maxAutoAnswers is 0)');
  else if (done >= max) held.push(`the factory has already accepted recommendations ${done} time(s) on this job (maxAutoAnswers is ${max})`);
  const items = grill.items || [];
  if (!items.length) held.push('the spec check file has no questions or gaps the factory can read');
  held.push(...grillFormatProblems(grill));
  const globs = cfg.approval?.escalatePaths || [];
  // A file name without its folder is protected only when every tracked file of that exact name (case kept) is.
  const everyCopy = new Map<string, boolean>();
  for (const f of Array.isArray(files) ? files : []) {
    const name = f.split('/').at(-1) ?? '';
    everyCopy.set(name, (everyCopy.get(name) ?? true) && matchesAny(f, globs));
  }
  const guarded = new Map([...everyCopy].filter(([, all]) => all).map(([n]): [string, string] => [n.replace(MARKS, ''), n]).filter(([k]) => k));
  // A protected directory is the last non-empty run of wildcard-free segments before a glob's last one:
  // `src/*/secret/**` gives `secret/`, `src/auth*/**` gives `src/`, and `**/*.pem` gives none.
  const dirOf = (glob: string): string => glob.split('/').slice(0, -1).join('/').split(/(?:^|\/)[^/]*[*?[\]{}][^/]*(?:\/|$)/).filter(Boolean).at(-1) ?? '';
  const dirs = new Set(globs.map((g) => dirOf(g).toLowerCase().replace(MARKS, '')).filter(Boolean).map((d) => `${d}/`));
  // A protected name or directory counts only where no name character comes before it.
  const named = (key: string, after = ''): RegExp => new RegExp(`(?<![A-Za-z0-9_.-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${after}`);
  for (const it of items) {
    const label = `${it.section} ${it.n}`;
    const text = it.text || '';
    const folded = text.toLowerCase();
    if (it.absolute) held.push(`${label} names an absolute path`);
    // A full stop after the name still counts (`edit core.mts.`); a longer name (`core.mts.bak`) does not.
    for (const [key, name] of guarded) if (named(key, String.raw`(?!\.?[A-Za-z0-9_-])`).test(text)) guard.push(`${label} names a protected file without its folder: ${name}`);
    for (const dir of dirs) if (named(dir).test(folded)) guard.push(`${label} names a protected path: ${dir}`);
    if (it.recommendation == null) held.push(`${label} has no recommended answer`);
    if (it.needsHuman !== true && it.needsHuman !== false) held.push(`${label} has no readable "Needs a human:" marker`);
    if (it.needsHuman === true) held.push(`${label} needs a human: ${it.reason || 'no reason given'}`);
    for (const p of it.paths || []) if (matchesAny(p, globs) || matchesAny(`${p}/`, globs)) guard.push(`${label} names a protected path: ${p}`);
  }
  return { held, waived };
}
