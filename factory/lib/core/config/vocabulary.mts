// Part of factory/lib/core.mts, split by area: the config area (the stages, risks, surfaces, job types and agent names), whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { JobType, Risk, Stage, Surface } from '../config-types.mts';

// Pure logic for the factory: no I/O, no git, no GitHub. Everything here is unit tested.

export const STAGES: readonly Stage[] = ['intake', 'decompose', 'design', 'spec', 'grill', 'acceptance', 'build', 'gate', 'review', 'approve', 'needs-human', 'merged', 'rejected', 'split'];
export const TERMINAL: readonly Stage[] = ['merged', 'rejected', 'split'];
export const RISKS: readonly Risk[] = ['low', 'medium', 'high'];
export const SURFACES: readonly Surface[] = ['ui', 'api', 'data', 'pii', 'auth', 'infra', 'deps', 'perf', 'docs', 'logic'];
export const TYPES: readonly JobType[] = ['feature', 'bug', 'refactor', 'docs', 'chore', 'spike'];
export const LESSON_AGENTS: readonly string[] = ['all', 'intake', 'design', 'spec', 'grill', 'builder', 'reviewers', 'approver'];
/** Readers that get a brief cut down to their own stage. Any other reader (approver, decompose) reads the full brief.md. */
export const BRIEF_ROLES: readonly string[] = ['intake', 'design', 'spec', 'grill', 'builder', 'reviewers'];
