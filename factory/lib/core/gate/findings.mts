// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { isObject, isOneOf } from '../values.mts';
import { SEVERITIES } from './slop-rules.mts';
import type { Severity } from './slop-rules.mts';

/** One finding of the slop and secrets scan. `blocking` is whether it fails the gate; only isBlocking reads it. */
export interface Finding {
  kind: 'slop' | 'secret';
  rule: string;
  file?: string;
  line?: number;
  detail?: string;
  severity: Severity;
  blocking: boolean;
}

/** What slopFinding builds a finding from. `severity` left out is a block. */
export interface SlopFindingInput {
  rule: string;
  file?: string;
  line?: number;
  detail?: string;
  severity?: unknown;
}

/**
 * Builds a slop finding; every slop rule goes through here. `blocking` is decided here and nowhere else: a flag never
 * blocks, in any mode; a block blocks only when `mode` (`slop.mode`) is 'fail'. An unknown severity is a bug in a rule.
 */
export function slopFinding({ rule, file, line, detail, severity = 'block' }: SlopFindingInput, mode: unknown): Finding {
  if (!isOneOf(SEVERITIES, severity)) throw new Error(`unknown severity ${JSON.stringify(severity)} in slop rule ${rule}`);
  return {
    kind: 'slop', rule, ...(file !== undefined && { file }), ...(line !== undefined && { line }), ...(detail !== undefined && { detail }),
    severity, blocking: severity === 'block' && mode === 'fail',
  };
}

/** Whether a finding fails the gate. The only reader of a finding's `blocking`. */
export const isBlocking = (f: unknown): boolean => isObject(f) && Boolean(f.blocking);

/** Whether a finding goes to the reviewers under `## Flags for reviewers` instead of failing or warning. */
export const isFlag = (f: unknown): boolean => isObject(f) && f.severity === 'flag' && !isBlocking(f);

/**
 * The gate file's scan sections, each present only when it has rows: the main scan, the job's own scan (`job`), then
 * one `## Flags for reviewers` section for both. A finding goes there only when the gate does not count it as
 * blocking; any other finding is a `BLOCKING` or `warning` row under its set's heading. Every row is one line.
 */
export function renderFindings({ main = [], job = [] }: { main?: readonly Finding[]; job?: readonly Finding[] } = {}): string[] {
  const row = (f: Finding, label: string, suffix = ''): string => `- ${label}\`${f.rule}\`${f.file ? ` in ${f.file}${f.line ? `:${f.line}` : ''}` : ''}${f.detail ? `: ${f.detail}` : ''}${suffix}`.replace(LINE_BREAKERS, ' ');
  const scan = (heading: string, findings: readonly Finding[]): string[] => {
    const rows = findings.filter((f) => !isFlag(f)).map((f) => row(f, isBlocking(f) ? 'BLOCKING ' : 'warning '));
    return rows.length ? [`${heading}\n\n${rows.join('\n')}`] : [];
  };
  const flags = [...main.filter(isFlag).map((f) => row(f, '')), ...job.filter(isFlag).map((f) => row(f, '', " (this job's config)"))];
  const intro = 'Not blocking. Confirm each one as a finding in your review, or explain why it is harmless.';
  return [
    ...scan('## Slop and secrets scan', main),
    ...scan("## Slop and secrets scan (this job's config)", job),
    ...(flags.length ? [`## Flags for reviewers\n\n${intro}\n\n${flags.join('\n')}`] : []),
  ];
}
