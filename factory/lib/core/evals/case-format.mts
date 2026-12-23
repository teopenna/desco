// Part of factory/lib/core.mts: the evals area (#576), whose public names evals/index.mts lists. An eval case's format: case.json's shape, the case id pattern and the files a case holds.
// Callers import from core.mts, not from here.
import type { GrillSection } from '../grill-file.mts';

// ---------------------------------------------------------------- the agent eval set (#158)

/** The two stages an eval case can test. */
export type EvalStage = 'grill' | 'review';
/** A planted case hides problems the agent should find; a clean one has none. */
export type EvalKind = 'planted' | 'clean';
/** The verdict an eval case expects: a planted grill case is right with revise or ask. */
export type EvalVerdictWord = 'revise-or-ask' | 'clear' | 'fail' | 'pass';
/** A risk or pain level of an eval case's job. */
export type EvalLevel = 'low' | 'medium' | 'high';

/** One `where` entry of an expected finding: a repository path, and optionally the lines a citation must overlap. */
export interface EvalWhere {
  path: string;
  from?: number;
  to?: number;
}

/** One expected finding of an eval case, as case.json holds it. */
export interface EvalExpected {
  key: string;
  summary: string;
  terms: string[][];
  where?: EvalWhere[];
  section?: GrillSection | 'any';
}

/** An eval case's case.json, format 1, as evalCaseProblems accepts it. */
export interface EvalCase {
  format: 1;
  id: string;
  stage: EvalStage;
  agent: string;
  reviewer?: string;
  kind: EvalKind;
  from: { issue: number; round: number; at: string; note: string };
  base: string;
  tree?: string;
  job: { title: string; type: string; risk: EvalLevel; pain: EvalLevel; surfaces: string[] };
  expected: EvalExpected[];
}

/** The shape of an eval case id, an expected finding's key and an eval run's name. */
export const EVAL_ID = /^[a-z0-9][a-z0-9-]{2,47}$/;
/** The job files an eval case of each stage holds under `inputs/`. */
export const EVAL_INPUTS = Object.freeze({
  grill: Object.freeze({ required: Object.freeze(['issue.md', 'intake.md', 'spec.md']), optional: Object.freeze(['design.md']) }),
  review: Object.freeze({ required: Object.freeze(['issue.md', 'intake.md', 'spec.md', 'build-1.md', 'gate-1.md']), optional: Object.freeze(['design.md']) }),
});
/** The repository files an attempt reads as they are today, laid over the case's base commit. */
export const EVAL_OVERLAY = Object.freeze({ grill: Object.freeze([]), review: Object.freeze(['factory/REVIEW_CONTRACT.md']) });
