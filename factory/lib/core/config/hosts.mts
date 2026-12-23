// Part of factory/lib/core.mts, split by area: the config area (the tracker and code host a config chooses), whose index.mts lists its public names. Callers import from core.mts, not from here.
import { azureConfigProblems } from '../azure.mts';
import { jiraConfigProblems } from '../jira.mts';
import { LINE_BREAKERS } from '../base.mts';
import type { CodeHostType, TrackerType } from '../config-types.mts';
import { dig, isOneOf } from '../values.mts';

/** The tracker and code host implementations a project may choose with `tracker.type` and `codeHost.type` (hostChoice). */
export const TRACKER_TYPES: readonly TrackerType[] = ['github', 'fake', 'jira', 'gitlab', 'azure'];
export const CODE_HOST_TYPES: readonly CodeHostType[] = ['github', 'gitlab', 'azure'];

/**
 * The tracker and code host a config chooses: `{ tracker, codeHost, problems }`. An absent type (or a block that is not a
 * plain object) reads as `github`; a value outside its list gives null and one problem naming the key, the allowed
 * values and the value as JSON on one line. A jira tracker also needs its tracker.jira block (jiraConfigProblems), and an
 * azure tracker or code host the azure block (azureConfigProblems).
 * Never throws for a JSON value.
 */
export function hostChoice(cfg: unknown): { tracker: TrackerType | null; codeHost: CodeHostType | null; problems: string[] } {
  const problems: string[] = [];
  const pick = <T extends string>(block: string, allowed: readonly T[]): T | 'github' | null => {
    const value = dig(cfg, block, 'type');
    if (value === undefined) return 'github';
    if (isOneOf(allowed, value)) return value;
    problems.push(`${block}.type must be one of: ${allowed.join(', ')} (it is ${JSON.stringify(value).replace(LINE_BREAKERS, ' ')}).`);
    return null;
  };
  const tracker = pick('tracker', TRACKER_TYPES);
  if (tracker === 'jira') problems.push(...jiraConfigProblems(dig(cfg, 'tracker')));
  const codeHost = pick('codeHost', CODE_HOST_TYPES);
  if (tracker === 'azure' || codeHost === 'azure') problems.push(...azureConfigProblems(cfg, { codeHost: codeHost === 'azure' }));
  return { tracker, codeHost, problems };
}
