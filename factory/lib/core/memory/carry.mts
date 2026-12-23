// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';

// ---------------------------------------------------------------- what carrying a lesson costs (#489)

/** One row of lessonCarry: what carrying a lesson cost and how often its mistake happened again while carried. */
export interface LessonCarry {
  id: string;
  carried: number;
  repeated: number;
  bytes: number;
  bytesCarried: number;
}

/**
 * What each lesson costs and whether carrying it went with its mistake stopping (#489): per lesson that some job's
 * lesson set carried, `carried` (jobs whose frozen set held it), `repeated` (of those, jobs the lesson's own `jobs` list
 * names: the mistake happened again while the brief carried the lesson), `bytes` (its text, UTF-8) and `bytesCarried`
 * (bytes times carried). `sets` is [{ job, set }], `set` the text of a job's lessons.json (lessonSet's file) or null.
 * Sorted by bytesCarried, most first, then id. A repeat is not proof the lesson failed, nor its absence proof it helped:
 * the eval set's lessons-off runs answer that. Pure; never throws; junk is skipped.
 */
export function lessonCarry(lessons: unknown, sets: unknown): LessonCarry[] {
  try {
    const byId = new Map<string, { id: string; carried: number; repeated: number; bytes: number; jobs: Set<unknown> }>();
    const all: readonly unknown[] = Array.isArray(lessons) ? lessons : [];
    for (const l of all) {
      if (!isPlain(l) || typeof l.id !== 'string' || typeof l.text !== 'string' || byId.has(l.id)) continue;
      const jobs: readonly unknown[] = Array.isArray(l.jobs) ? l.jobs : [];
      byId.set(l.id, { id: l.id, carried: 0, repeated: 0, bytes: Buffer.byteLength(l.text), jobs: new Set(jobs) });
    }
    const given: readonly unknown[] = Array.isArray(sets) ? sets : [];
    for (const s of given) {
      if (!isPlain(s) || typeof s.job !== 'string' || typeof s.set !== 'string') continue;
      let file: unknown;
      try { file = JSON.parse(s.set); } catch { continue; }
      const held: readonly unknown[] = isPlain(file) && Array.isArray(file.lessons) ? file.lessons : [];
      const ids = new Set(held.map((l) => (isPlain(l) ? l.id : null)));
      for (const id of ids) {
        const row = typeof id === 'string' ? byId.get(id) : undefined;
        if (!row) continue;
        row.carried++;
        if (row.jobs.has(s.job)) row.repeated++;
      }
    }
    return [...byId.values()].filter((r) => r.carried > 0)
      .map(({ id, carried, repeated, bytes }) => ({ id, carried, repeated, bytes, bytesCarried: bytes * carried }))
      .sort((a, b) => b.bytesCarried - a.bytesCarried || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } catch {
    return [];
  }
}
