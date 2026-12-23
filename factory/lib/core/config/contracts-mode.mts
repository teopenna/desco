// Part of factory/lib/core.mts, split by area: the config area (the function-contract mode), whose index.mts lists its public names. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import type { ContractsMode } from '../config-types.mts';
import { isOneOf, isPlain } from '../values.mts';

const CONTRACT_MODES: readonly ContractsMode[] = ['off', 'public', 'all'];

/**
 * The project's function-contract mode.
 * Requires: nothing; any JSON value is read.
 * Ensures: returns cfg.contracts when it is exactly 'off', 'public' or 'all', and 'public' otherwise, so a typo never turns the check off.
 */
export function contractsMode(cfg: unknown): ContractsMode {
  const value = isPlain(cfg) ? cfg.contracts : undefined;
  return isOneOf(CONTRACT_MODES, value) ? value : 'public';
}

/**
 * What is wrong with the `contracts` key, for job.mjs's start-up check.
 * Requires: nothing; any JSON value is read.
 * Ensures: returns [] for a missing key or one of the three modes, else one problem naming the value as JSON on one line.
 */
export function contractsConfigProblems(cfg: unknown): string[] {
  const value = isPlain(cfg) ? cfg.contracts : undefined;
  if (value === undefined || isOneOf(CONTRACT_MODES, value)) return [];
  return [`contracts must be one of: ${CONTRACT_MODES.join(', ')} (it is ${JSON.stringify(value).replace(LINE_BREAKERS, ' ')}).`];
}
