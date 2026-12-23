// Part of the job program (factory/cli/job.mts): the grill command: recording the spec check (#582). What it decides is
// a set of pure functions in factory/lib/core/commands/grill.mts (#588); the command loads the job, gathers the facts
// each phase needs, and applies each decision in the order it gives.
import {
  decideGrillAutoAnswer,
  decideGrillCheck,
  decideGrillDesignCopy,
  decideGrillFollowUp,
  decideGrillLessons,
  decideGrillOutcome,
  decideGrillSettled,
  decideGrillStart,
} from '../../lib/core.mts';
import {
  git,
  jobDir,
  writeJobFile,
} from '../../lib/env.mts';
import {
  jobFileExists,
  pathExists,
  readJobFile,
  removeJobFileIfPresent,
  writeJobFileAsIs,
} from '../../lib/job-files.mts';
import { cfg, fail } from './session.mts';
import { jobText, loadJob } from './jobs.mts';
import { comment } from './host-text.mts';
import { blockJob, recordMistake, recordSloppy, refuseSloppy, stageRefusal, transition } from './transition.mts';
import { lessonsForJob } from './lesson-sets.mts';
import { readNoteStore } from './context-files.mts';
import { acceptRecommendations, earlierFor } from './spec-rounds.mts';
import { report } from './briefs.mts';
import { callerSources, specAccepted, writeProbes } from './spec.mts';
import type { Args } from './args.mts';
import type { JobRecord } from './jobs.mts';

export const grillCommand: (args: Args) => void = ({ _, flags }) => {
  const job = loadJob(_[0]);
  const file = `grill-${job.specRound}.md`;
  const start = decideGrillStart(job, { stageRefusal: stageRefusal(job, 'grill'), result: flags.result, grillExists: jobFileExists(job.id, file), specExists: jobFileExists(job.id, 'spec.md'), dir: jobDir(job.id) });
  if (start.kind === 'refuse') fail(start.message);
  if (start.kind === 'refuse-sloppy') refuseSloppy(job, start.found, start.message);
  const { result } = start;
  const text = readJobFile(job.id, start.file);
  const spec = readJobFile(job.id, 'spec.md');
  // A job with a lesson set is checked against it, never the live memory, and a set that cannot be read fails. A job without one reads the live memory: a parse error throws here, and a value that is not a list fails.
  const lessons = decideGrillLessons(lessonsForJob(job));
  if (lessons.kind === 'refuse') fail(lessons.message);
  const earlier = earlierFor(job);
  let noteIds = null;
  try { noteIds = readNoteStore().map((n) => n.id); } catch { /* an unreadable store: any note id counts */ }
  const check = decideGrillCheck(job, { result, file: start.file, text, spec, lessons: lessons.lessons, earlier, noteIds, cfg });
  if (check.kind === 'refuse-sloppy') refuseSloppy(job, check.found, check.message);
  writeJobFile(job, check.snapshot.name, check.snapshot.content);
  const design = decideGrillDesignCopy(job, jobText(job, 'design.md'));
  if (design) {
    try {
      writeJobFileAsIs(job.id, design.name, design.content);
    } catch {
      // The next round names design-<n>.md as missing or unreadable and reads the whole spec.
    }
  }
  if (check.settled) recordSloppy(job, decideGrillSettled(job, { text, spec, open: check.open, ...settledTexts(job, check.settled) }));
  const sources = callerSources(job);
  // The worktree's committed paths are read only when it exists: git cannot run in a missing folder.
  const files = job.worktree && pathExists(job.worktree) ? git(['ls-files', '-z'], job.worktree).split('\0').filter(Boolean) : null;
  const outcome = decideGrillOutcome(job, { result, file: start.file, grill: check.grill, spec, open: check.open, sources, files, summary: flags.summary, cfg, now: Date.now() });
  removeJobFileIfPresent(job.id, outcome.remove);
  if (outcome.specCheckRounds) job.specCheckRounds = [...outcome.specCheckRounds];
  if (outcome.specSignatures) job.specSignatures = [...outcome.specSignatures];
  const probeFile = outcome.probes ? writeProbes(job, [{ title: 'Boundary probes', ...outcome.probes }]) : null;
  if (outcome.mistake) recordMistake(job, outcome.mistake.stage, outcome.mistake.kind, outcome.mistake.detail);
  const then = decideGrillFollowUp(job, { route: outcome.route, file: start.file, probeFile, grill: check.grill });
  if (then.kind === 'stall') {
    recordSloppy(job, then.sloppy);
    blockJob(job, then.reason, then.waitingFor);
    return report(job, then.message);
  }
  if (then.kind === 'auto-answer') {
    const n = acceptRecommendations(job, 'factory', then.waived);
    const said = decideGrillAutoAnswer({ file: start.file, feedbackNumber: n, waived: then.waived });
    comment(job, said.comment);
    return report(job, said.message);
  }
  if (then.kind === 'builder-gaps') {
    writeJobFile(job, then.file.name, then.file.content);
    comment(job, then.comment);
    return specAccepted(job, then.headline);
  }
  if (then.kind === 'spec') {
    job.specRound = then.specRound;
    transition(job, 'spec', then.note);
    return report(job, then.message);
  }
  if (then.kind === 'block') {
    blockJob(job, then.reason, then.waitingFor);
    comment(job, then.comment);
    return report(job, then.message);
  }
  specAccepted(job, then.headline);
};

/** grill-<r>.md and spec-<r>.md of each settled round `rounds` names, read in that order (jobText: null when missing, false when unreadable). */
function settledTexts(job: JobRecord, rounds: readonly number[]): { earlier: Record<number, string | false | null>; specs: Record<number, string | false | null> } {
  const earlier: Record<number, string | false | null> = {};
  const specs: Record<number, string | false | null> = {};
  for (const r of rounds) {
    earlier[r] = jobText(job, `grill-${r}.md`);
    specs[r] = jobText(job, `spec-${r}.md`);
  }
  return { earlier, specs };
}
