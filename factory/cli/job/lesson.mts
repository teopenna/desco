// Part of the job program (factory/cli/job.mts): the lesson command: the factory's memory of its own mistakes (#582).
// What it decides is a pure function in factory/lib/core/commands/lesson.mts (#588), in two phases: what can be told
// before the memory is read, then each action on the memory read; the command gathers the facts and applies the result
// in the order it gives.
import {
  decideLesson,
  decideLessonEdit,
  decideLessonStart,
  decideLessonUnarchive,
} from '../../lib/core.mts';
import { cfg, fail, say, tracker } from './session.mts';
import { loadJob } from './jobs.mts';
import { hasOrigin } from './git.mts';
import { briefLessons, readMemory } from './lesson-sets.mts';
import { fileLessonTickets, saveMemory, updateLessonTicket } from './lesson-tickets.mts';
import type { LessonApply, LessonDecision, TicketStep } from '../../lib/core/commands/index.mts';
import type { Args } from './args.mts';

/** Takes a lesson decision's ticket step; origin is asked only where the step depends on it. */
function applyTickets(step: TicketStep): void {
  if (step.kind === 'by-origin') return applyTickets(hasOrigin() ? step.withOrigin : step.withoutOrigin);
  if (step.kind === 'say') { for (const line of step.lines) say(line); return; }
  if (step.kind === 'update-and-file') updateLessonTicket(step.lesson);
  if (step.kind !== 'none') fileLessonTickets(step.lessons);
}

/** Applies a lesson decision: a refusal or a throw stops; otherwise the memory is saved, the lines said, the tickets taken care of. */
function applyLesson(d: LessonDecision | LessonApply): void {
  if (d.kind === 'refuse') fail(d.message);
  if (d.kind === 'throw') throw new Error(d.message);
  const done = d.kind === 'by-origin' ? (hasOrigin() ? d.withOrigin : d.withoutOrigin) : d;
  if (done.save) saveMemory(done.save);
  for (const line of done.lines) say(line);
  applyTickets(done.tickets);
}

export const lessonCommand: (args: Args) => void = ({ _, flags }) => {
  const [action, id] = _;
  const start = decideLessonStart(_, flags);
  if (start.kind === 'refuse') fail(start.message);
  if (start.kind === 'edit') return applyLesson(decideLessonEdit(briefLessons(readMemory()), start.id, start.changes, new Date().toISOString()));
  if (start.kind === 'unarchive') return applyLesson(decideLessonUnarchive(readMemory(), start.id, { cfg, now: new Date().toISOString() }));
  const lessons = briefLessons(readMemory());
  const job = start.job === null ? undefined : loadJob(start.job);
  applyLesson(decideLesson(action, id, flags, { lessons, job, trackerEnabled: tracker.enabled, cfg, now: new Date().toISOString() }));
};
