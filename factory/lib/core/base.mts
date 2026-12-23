// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { createHash } from 'node:crypto';
import type { BinaryLike } from 'node:crypto';

// Line breaks any reader might split on, and other control characters: never inside a rendered line.
export const LINE_BREAKERS = /[\x00-\x1f\x7f\x85\u2028\u2029]/g;

/** The SHA-256 of `text`, as lower-case hex. */
export const sha256 = (text: BinaryLike): string => createHash('sha256').update(text).digest('hex');

/** How an id is written in text: `#12` for a number, `PROJ-123` as it is for a key. */
export const ticketRef = (id: unknown): string => (typeof id === 'number' ? `#${id}` : String(id));

/** A full commit id as git prints it: 40 lower-case hex characters (SHA-1) or 64 (SHA-256). */
export const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** A stable yes/no for "is this one in the sample", so the same job always gets the same answer. */
export function sampled(id: unknown, rate: number): boolean {
  return rate > 0 && hashFraction(String(id)) < rate;
}

/** A fraction from 0 to under 1 from the FNV-1a hash of `str`: the same text always gives the same one. */
export function hashFraction(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}
