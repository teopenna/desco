// Part of factory/lib/core.mts: the grill area (#578), whose public names grill/index.mts lists.
// How much of the spec a round 2+ spec check reads, and why.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { specSectionDiff, touchedSections } from '../spec/index.mts';
import { dig, isOneOf, isPlain, lookup, timeOf } from '../values.mts';
import { SCOPE_ERROR, SCOPE_RULES } from '../spec-scope.mts';
import type { SectionChange, TouchedSection } from '../spec/index.mts';
import type { ScopeRule } from '../spec-scope.mts';

const HUMAN_FEEDBACK_KINDS = ['human-answer', 'human-correction'] as const;

/**
 * Whether a human gave feedback since the previous spec check began: 'gave', 'unknown' when the history or the
 * mistakes cannot tell, or null. Every feedback records a human mistake; accepting the recommendations records none.
 */
function feedbackSince(history: unknown, mistakes: unknown): 'gave' | 'unknown' | null {
  const entries: readonly unknown[] = Array.isArray(history) ? history : [];
  const grills = entries.filter((h): h is Record<string, unknown> => isPlain(h) && h.stage === 'grill');
  const start = grills.length >= 2 ? timeOf(grills.at(-2)?.at) : NaN;
  let unknown = Number.isNaN(start) || !(mistakes === undefined || Array.isArray(mistakes));
  const recorded: readonly unknown[] = Array.isArray(mistakes) ? mistakes : [];
  for (const m of recorded) {
    if (!isPlain(m) || !isOneOf(HUMAN_FEEDBACK_KINDS, m.kind)) continue;
    const at = timeOf(m.at);
    if (Number.isNaN(at)) unknown = true;
    else if (at >= start) return 'gave';
  }
  return unknown ? 'unknown' : null;
}

/** One reason decideSpecScope reads the whole spec: its rule and what it found. */
export interface ScopeReason {
  rule: ScopeRule;
  detail: string;
}

/** How much of the spec a round 2+ spec check reads, and why. */
export interface SpecScope {
  round: number;
  since: number;
  read: 'sections' | 'full';
  reasons: ScopeReason[];
  fraction: { unmatched: number; larger: number } | null;
  threshold: number | null;
  changed: SectionChange[];
  touched: TouchedSection[];
}

/**
 * How much of the spec a round 2+ spec check reads: `{ round, since, read, reasons, fraction, threshold, changed,
 * touched }`, read being 'sections' (only the changed and touched sections) or 'full' with every reason found.
 * input: `{ job, previous, current, designBefore, designNow }`, each text a string, null when its file does not
 * exist, or anything else when it could not be read (spec-<since>.md, spec.md, design-<since>.md, design.md).
 * Null when the job is not in stage grill from spec round 2. Pure; never throws: a throw is a full read.
 */
export function decideSpecScope(input: unknown, cfg: unknown = DEFAULT_CONFIG): SpecScope | null {
  let job: Record<string, unknown>;
  let round: number;
  try {
    if (!isPlain(input)) return null;
    const given = input.job;
    if (!isPlain(given) || given.stage !== 'grill') return null;
    job = given;
    const r = job.specRound;
    if (typeof r !== 'number' || !Number.isSafeInteger(r) || r < 2) return null;
    round = r;
  } catch {
    return null;
  }
  const since = round - 1;
  const full = (reasons: ScopeReason[]): SpecScope => ({ round, since, read: 'full', reasons, fraction: null, threshold: null, changed: [], touched: [] });
  try {
    const { previous, current, designBefore, designNow } = input;
    const { history, mistakes } = job;
    const raw = dig(cfg, 'grill', 'fullReadAbove');
    const threshold = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : null;
    const found = new Map<ScopeRule, string>();
    const textOrNull = (t: unknown): t is string | null => typeof t === 'string' || t === null;
    if (previous === null) found.set('no-snapshot', `\`spec-${since}.md\`, the spec as round ${since} checked it, is missing, so the factory cannot tell what changed.`);
    const unread = ([[textOrNull(previous), `spec-${since}.md`], [typeof current === 'string', 'spec.md'], [textOrNull(designBefore), `design-${since}.md`], [textOrNull(designNow), 'design.md']] as const)
      .filter(([ok]) => !ok).map(([, name]) => `\`${name}\``);
    if (unread.length) found.set('unreadable', `The factory could not read ${unread.join(', ')}.`);
    const diff = typeof previous === 'string' && typeof current === 'string' ? specSectionDiff(previous, current) : null;
    const copy = `The spec or its round-${since} copy`;
    const parseDetails: Readonly<Record<string, string>> = {
      'empty-spec': `${copy} has no text.`,
      'unclosed-fence': `${copy} has a code fence that never closes, so its sections cannot be told apart.`,
      'duplicate-heading': `${copy} has two sections under the same heading, so they cannot be told apart.`,
    };
    for (const p of diff?.problems ?? []) {
      const detail = lookup(parseDetails, p);
      if (detail !== undefined && isOneOf(SCOPE_RULES, p)) found.set(p, detail);
    }
    const read = diff !== null && !diff.problems.length ? diff : null;
    const touched = read ? touchedSections(read, current) : null;
    if (diff?.problems.includes('error') || touched?.problems.length) found.set('error', SCOPE_ERROR);
    if (read && !read.changed.length) found.set('unchanged', `No section changed since round ${since}: the spec is the same, or only its sections moved.`);
    if (read && threshold === 0) found.set('over-threshold', '`grill.fullReadAbove` is 0, so the whole spec is always read.');
    else if (read?.fraction && threshold !== null && read.fraction.unmatched / read.fraction.larger > threshold) {
      found.set('over-threshold', `${read.fraction.unmatched} of ${read.fraction.larger} lines changed, more than \`grill.fullReadAbove\` (${threshold}) of the spec.`);
    }
    if (threshold === null) found.set('config', '`grill.fullReadAbove` is not a number from 0 to 1, so the factory cannot tell how much change is too much.');
    if (textOrNull(designBefore) && textOrNull(designNow)) {
      const flat = (t: string): string => t.replace(/\s+/g, ' ').trim();
      if (designBefore === null && designNow !== null) found.set('design-changed', `\`design.md\` has no copy from round ${since} to compare (the round may predate design copies), so it counts as changed.`);
      else if (designBefore !== null && designNow === null) found.set('design-changed', `\`design.md\` was removed since round ${since}.`);
      else if (designBefore !== null && designNow !== null && flat(designBefore) !== flat(designNow)) found.set('design-changed', `\`design.md\` changed since round ${since}.`);
    }
    const feedback = feedbackSince(history, mistakes);
    if (feedback === 'gave') found.set('human-feedback', `A human gave feedback since round ${since}'s spec check began.`);
    if (feedback === 'unknown') found.set('human-feedback', `The factory could not tell whether a human gave feedback since round ${since}'s spec check began.`);
    const reasons = SCOPE_RULES.flatMap((rule): ScopeReason[] => {
      const detail = found.get(rule);
      return detail === undefined ? [] : [{ rule, detail }];
    });
    // With no reason the spec and its copy were both read and every section parsed, so `read` and `touched` are set.
    if (!reasons.length && read && touched) {
      return { round, since, read: 'sections', reasons, fraction: read.fraction, threshold, changed: read.changed, touched: touched.touched };
    }
    return { round, since, read: 'full', reasons, fraction: read ? read.fraction : null, threshold, changed: [], touched: [] };
  } catch {
    return full([{ rule: 'error', detail: SCOPE_ERROR }]);
  }
}
