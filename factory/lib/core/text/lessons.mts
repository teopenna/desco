// Part of factory/lib/core.mts: the text area (#578), whose public names text/index.mts lists.
// The human-readable view of the factory's memory, LESSONS.md.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isArchived, lessonLines, lessonsToPromote, promotionOf, promotionTicket } from '../memory/index.mts';
import { dig, isPlain, timeOf } from '../values.mts';
import { ticketRef } from '../base.mts';

/** The day a lesson was archived, YYYY-MM-DD; only for a lesson isArchived reads as archived. */
export const archivedDay = (lesson: unknown): string => new Date(timeOf(dig(lesson, 'archivedAt'))).toISOString().slice(0, 10);

const ARCHIVED_NOTE = 'These lessons are left out of the briefs of jobs planned from now on: no job sighted them in `memory.retireAfterJobs` counted jobs they apply to. A sighting or `node factory/bin/job.mjs lesson unarchive <id>` brings one back.';

/**
 * The human-readable view of the factory's memory: lessons waiting for a check, checks that landed, every lesson not
 * archived, then the archived ones. Generated; the source is lessons.json.
 */
export function renderLessons(lessons: readonly unknown[], cfg: unknown = DEFAULT_CONFIG): string {
  const lines = ['# Factory lessons', '', 'What this factory has learned from its own mistakes on this codebase. Generated from `factory/memory/lessons.json`; change it with `node factory/bin/job.mjs lesson`, not by hand.', ''];
  if (!lessons.length) lines.push('Nothing recorded yet.');
  const promote = lessonsToPromote(lessons, cfg);
  if (promote.length) lines.push('## Waiting for a check', '');
  for (const l of promote) {
    const ticket = promotionTicket(l, cfg);
    const p = promotionOf(l, cfg);
    // Never skips: a lesson waiting for a check has both.
    if (!ticket || !p) continue;
    lines.push(`### ${ticket.title}`, '', `Ticket: ${p.issue === null ? 'not filed yet' : ticketRef(p.issue)}`, '', ticket.body, '');
  }
  const landed = lessons.flatMap((l) => {
    const p = promotionOf(l, cfg);
    // A landed promotion has a check and a landedAt, and only a plain object has a promotion.
    return p?.state === 'landed' && isPlain(l) ? [`- [${l.id}] ${p.check} (landed ${(p.landedAt ?? '').slice(0, 10)})`] : [];
  });
  if (landed.length) lines.push('## Checks that landed', '', ...landed, '');
  const archived = lessons.filter((l) => isArchived(l, cfg));
  const live = lessons.filter((l) => !archived.includes(l));
  // Number(), as subtraction reads a field: a lesson with no seen count sorts as NaN, which compares equal to any.
  const seenOf = (l: unknown): number => Number(dig(l, 'seen'));
  if (live.length) lines.push('## All lessons', '', ...lessonLines(live.sort((a, b) => seenOf(b) - seenOf(a))));
  if (archived.length) {
    const newestFirst = archived.sort((a, b) => timeOf(dig(b, 'archivedAt')) - timeOf(dig(a, 'archivedAt')));
    const line = (l: unknown): string => {
      const f: Record<string, unknown> = isPlain(l) ? l : {};
      return `- [${f.id}] ${f.text} (archived ${archivedDay(l)}; seen ${f.seen} time${f.seen === 1 ? '' : 's'})`;
    };
    lines.push('## Archived', '', ARCHIVED_NOTE, '', ...newestFirst.map(line), '');
  }
  return lines.join('\n').trimEnd() + '\n';
}
