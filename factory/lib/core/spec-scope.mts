// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// What the spec check's scope decision (decideSpecScope) can say when it reads the whole spec, shared with the brief that shows it.

// Every reason decideSpecScope gives for a full read, in the order it lists them.
export const SCOPE_RULES = ['no-snapshot', 'unreadable', 'empty-spec', 'unclosed-fence', 'duplicate-heading', 'unchanged', 'over-threshold', 'config', 'design-changed', 'human-feedback', 'error'] as const;

/** One reason for a full read. */
export type ScopeRule = typeof SCOPE_RULES[number];

export const SCOPE_ERROR = 'The factory could not work out what changed.';
