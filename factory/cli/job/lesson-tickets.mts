// Part of the job program (factory/cli/job.mts): the tracker tickets of lessons waiting for a check, and saving the memory (#582).
// What is filed or edited, and every line said about it, is decided in factory/lib/core/commands/lesson.mts (#588);
// these helpers ask the tracker and apply each answer's decision.
import {
  decideTicketCreated,
  decideTicketFiled,
  decideTicketFiling,
  decideTicketSearch,
  decideTicketUpdate,
  renderLessons,
  ticketFilingFailure,
  ticketUpdateFailure,
  waitingTicket,
} from '../../lib/core.mts';
import { saveLessons } from '../../lib/env.mts';
import { attempt } from '../../lib/hosts.mts';
import { cfg, say, tracker } from './session.mts';
import { hasOrigin } from './git.mts';
import { firstLine, hostText } from './host-text.mts';
import type { TicketId } from '../../lib/core/tickets.mts';
import type { PromotionTicket } from '../../lib/core/memory/index.mts';

export const saveMemory = (lessons: readonly unknown[]): void => saveLessons(lessons, renderLessons(lessons, cfg));

/** A waiting lesson's ticket as it leaves the machine: local roots blanked through hostText in the text and draft before the title is cut, then in the whole. */
function trackerTicket(lesson: unknown): PromotionTicket {
  return waitingTicket(lesson, cfg, (s: unknown): string => hostText(null, s));
}

/** The tracker issue for a ticket: the one its Factory-Source line finds, else one filed now. Throws when either fails. */
function ticketIssue(ticket: PromotionTicket, labels: readonly string[]): { issue: TicketId; found: boolean } {
  const search = decideTicketSearch(attempt(() => tracker.findBySource(ticket.key, 'all')));
  if (search.kind === 'throw') throw new Error(search.message);
  if (search.kind === 'found') return { issue: search.issue, found: true };
  for (const l of labels) tracker.ensureLabel(l);
  const made = decideTicketCreated(attempt(() => tracker.create({ title: ticket.title, labels: [...labels], body: hostText(null, ticket.body) })));
  if (made.kind === 'throw') throw new Error(made.message);
  return { issue: made.issue, found: false };
}

/**
 * Files one tracker ticket for each lesson waiting for a check that has none, saving each number as soon as it is
 * known so an interruption never files twice. Silent with the tracker off or no origin. Never throws; a failure is one line.
 */
export function fileLessonTickets(lessons: readonly unknown[]): void {
  const start = decideTicketFiling(lessons, { trackerEnabled: tracker.enabled, cfg });
  // Origin is asked only when a lesson is due and the tracker is on, as before.
  const plan = start.kind === 'by-origin' ? (hasOrigin() ? start.withOrigin : start.withoutOrigin) : start;
  if (plan.kind === 'none') return;
  let current: readonly unknown[] = lessons;
  for (const lesson of plan.due) {
    try {
      const ticket = ticketIssue(trackerTicket(lesson), plan.labels);
      const filed = decideTicketFiled(current, lesson.id, ticket, { cfg, now: new Date().toISOString() });
      if (filed.kind === 'throw') throw new Error(filed.message);
      current = filed.lessons;
      saveMemory(current);
      say(filed.message);
    } catch (e) {
      say(ticketFilingFailure(lesson.id, firstLine(e)));
    }
  }
}

/** The lesson's filed ticket shows its current draft and count. A failure is one line; it never throws. */
export function updateLessonTicket(lesson: unknown): void {
  const start = decideTicketUpdate(lesson, { trackerEnabled: tracker.enabled, cfg });
  const step = start.kind === 'by-origin' ? (hasOrigin() ? start.withOrigin : start.withoutOrigin) : start;
  if (step.kind === 'none') return;
  const { issue } = step;
  try {
    const t = trackerTicket(lesson);
    const r = attempt(() => tracker.edit(issue, { title: t.title, body: hostText(null, t.body) }));
    if (!r.ok) say(ticketUpdateFailure(issue, lesson, firstLine(r.err)));
  } catch (e) {
    say(ticketUpdateFailure(issue, lesson, firstLine(e)));
  }
}
