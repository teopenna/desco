// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.

/** One problem a spec check finds: its rule and what to do about it. */
export interface Probe {
  rule: string;
  message: string;
}

/** What a spec check that reads anchors gives: the anchors that fired and the problems. */
export interface AnchorCheck {
  anchors: string[];
  problems: Probe[];
}

/** What a spec check that reads acceptance criteria gives: the criterion ids and the problems. */
export interface CriteriaCheck {
  criteria: string[];
  problems: Probe[];
}

/** What a spec check that gives only problems gives. */
export interface ProbeCheck {
  problems: Probe[];
}

/** Puts `text` before the first problem's message, so the first of them says why the rest apply. */
export function leadWith(problems: Probe[], text: string): void {
  const first = problems[0];
  if (first) problems[0] = { ...first, message: `${text} ${first.message}` };
}

export const probe = (rule: string, message: string): Probe => ({ rule, message });
