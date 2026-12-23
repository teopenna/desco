// Part of the job program (factory/cli/job.mts): the note command: research notes (#320) (#582). What it decides is
// a pure function in factory/lib/core/commands/context.mts (#588); the command gathers the facts and applies it.
import {
  decideNoteChange,
  decideNoteRead,
  decideNoteStart,
  notesWriteFailure,
} from '../../lib/core.mts';
import {
  errorCode,
  saveNotes,
  withNotesLock,
} from '../../lib/env.mts';
import { SELF, cfg, fail, say } from './session.mts';
import { loadJob } from './jobs.mts';
import { readNoteStore } from './context-files.mts';
import type { Args } from './args.mts';

/** `note`: research notes, facts from outside sources kept with their source and when they were last verified (#320). */
export const noteCommand: (args: Args) => void = ({ _, flags }) => {
  const start = decideNoteStart({ words: _, flags });
  if (start.kind === 'refuse') fail(start.message);
  // Only note add takes --job; the job is loaded (an unknown one fails the command) before the clock is read, as before.
  const job = start.kind === 'add' && start.job !== undefined ? loadJob(start.job).id : undefined;
  const now = new Date().toISOString();
  if (start.kind === 'list' || start.kind === 'show') {
    const read = decideNoteRead(start, readNoteStore(), { now, cfg, self: SELF });
    if (read.kind === 'refuse') fail(read.message);
    for (const line of read.lines) say(line);
    return;
  }
  // Under the lock every stop is thrown, never passed to fail, whose exit would skip the lock's release.
  const message = withNotesLock(() => {
    const change = decideNoteChange(start, readNoteStore(), { now, cfg, job });
    if (change.kind === 'throw') throw new Error(change.message);
    try { saveNotes(change.text); } catch (e) { throw new Error(notesWriteFailure(errorCode(e))); }
    return change.message;
  });
  say(message);
};
