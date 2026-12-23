// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// Text the runner did not write, cut by code points and made safe to log. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { blankRoots } from '../secrets.mts';

/** The first `n` code points of `s`. */
export const headPoints = (s: string, n: number): string => [...s.slice(0, 2 * n)].slice(0, n).join('');
/** The last `n` code points of `s`. */
export const tailPoints = (s: string, n: number): string => [...s.slice(-2 * n)].slice(-n).join('');

/** A one-line string the runner did not write, made safe to log: roots blanked, line breaks a space, 300 code points. */
export function outsideLine(value: unknown, roots: unknown): string {
  return typeof value === 'string' ? headPoints(blankRoots(value, roots).replace(LINE_BREAKERS, ' '), 300) : '';
}

/** Output the runner did not write, made safe to log: roots blanked, then its last 2000 code points. */
export function outsideTail(value: unknown, roots: unknown): string {
  return typeof value === 'string' ? tailPoints(blankRoots(value, roots), 2000) : '';
}
