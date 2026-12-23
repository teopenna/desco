// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// What the installer prints for a stackPreset result: the Stack lines and the "Next" step 1.
// Callers import from core.mts, not from here.
import { oneLine } from '../markdown.mts';
import { isPlain } from '../values.mts';

const stringsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
/** The stack a stackPreset result applied, with its string name, or null. */
function appliedStack(result: unknown): { name: string; stack: Record<string, unknown> } | null {
  const stack = isPlain(result) ? result.stack : null;
  if (!isPlain(stack)) return null;
  const { name } = stack;
  return typeof name === 'string' ? { name, stack } : null;
}

/** The lines the installer prints for a preset's config, without their two-space indent. */
function presetConfigLines(config: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const { approval, setup, checks, regression, slop } = config;
  const paths = stringsOf(isPlain(approval) ? approval.escalatePaths : null);
  if (paths.length) lines.push(`escalate to a human: ${paths.map(oneLine).join(', ')}`);
  for (const cmd of stringsOf(setup)) lines.push(`setup: ${oneLine(cmd)}`);
  for (const check of Array.isArray(checks) ? checks : []) {
    if (!isPlain(check)) continue;
    const { name, cmd } = check;
    if (typeof name === 'string' && typeof cmd === 'string') lines.push(`check ${oneLine(name)}: ${oneLine(cmd)}`);
  }
  if (isPlain(regression) && typeof regression.cmd === 'string') {
    const on = stringsOf(regression.paths);
    lines.push(`regression: ${oneLine(regression.cmd)}${on.length ? ` on ${on.map(oneLine).join(', ')}` : ''}`);
  }
  for (const rule of isPlain(slop) && Array.isArray(slop.rules) ? slop.rules : []) {
    if (!isPlain(rule)) continue;
    const { name, severity } = rule;
    if (typeof name === 'string') lines.push(`slop rule ${oneLine(name)}${typeof severity === 'string' ? ` (${oneLine(severity)})` : ''}`);
  }
  return lines;
}

/** The `Stack:` lines the installer prints for a stackPreset result: applied, found (several matched) or none. Never throws. */
export function describePreset(result: unknown): string[] {
  try {
    const applied = appliedStack(result);
    if (applied) {
      // appliedStack found a stack on it, so result is a plain object.
      const config = isPlain(result) ? result.config : undefined;
      return [`Stack: ${oneLine(applied.name)} (preset applied)`, ...(isPlain(config) ? presetConfigLines(config).map((l) => `  ${l}`) : [])];
    }
    const found = stringsOf(isPlain(result) ? result.matched : null);
    return [found.length ? `Stack: found ${found.map(oneLine).join(', ')}; no preset applied` : 'Stack: none detected'];
  } catch {
    return ['Stack: none detected'];
  }
}

/** The installer's "Next" step 1 when no preset was applied. */
const TODAY_STEP = Object.freeze([
  '  1. Open factory/factory.config.json and set "checks" to the commands that prove a build is good',
  '     (lint, typecheck, tests, build). With none set, the factory guesses from package.json and similar.',
]);

/** The installer's "Next" step 1 for a stackPreset result (or null when the config existed), as a new array. Never throws. */
export function presetNextStep(result: unknown): string[] {
  try {
    const applied = appliedStack(result);
    if (!applied) return [...TODAY_STEP];
    const { note } = applied.stack;
    const lines = [`  1. Review what the ${oneLine(applied.name)} preset added to factory/factory.config.json, listed under Stack above, and change anything that does not fit.`];
    const text = typeof note === 'string' ? oneLine(note) : '';
    if (text.trim()) lines.push(`     ${text}`);
    return lines;
  } catch {
    return [...TODAY_STEP];
  }
}
