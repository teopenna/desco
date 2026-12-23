// Part of the job program (factory/cli/job.mts): the team, adopt, restore and record commands (#582). What each decides
// is a pure function in factory/lib/core/commands/team.mts (#588), in phases where a fact comes only from an effect (the
// shared jobs on origin, a ticket's comments, a git fetch); a command here gathers the facts and applies each phase's
// result in the order it gives.
import { resolve } from 'node:path';
import {
  decideAdoptClaim,
  decideAdoptFinish,
  decideAdoptRecord,
  decideAdoptStart,
  decidePlacement,
  decidePlacementStep,
  decideRecord,
  decideRecordStart,
  decideRestore,
  decideRestoreStart,
  decideTeam,
  decideTeamStart,
  isJobId,
  recordLine,
  sharedJobFiles,
} from '../../lib/core.mts';
import {
  ROOT,
  gitRaw,
  gitTry,
  jobDir,
  listJobIds,
  saveJob,
} from '../../lib/env.mts';
import {
  jobFileExists,
  makeDir,
  writeJobFileAsIs,
} from '../../lib/job-files.mts';
import { attempt } from '../../lib/hosts.mts';
import { dig } from '../../lib/core/values.mts';
import { SELF, cfg, fail, say, tracker } from './session.mts';
import { asJob, listJobs, loadJob } from './jobs.mts';
import { hasOrigin } from './git.mts';
import { claimHours, instanceName, releaseClaim, takeClaim } from './claims.mts';
import { RECORDS, publishRecord } from './records.mts';
import { sharedRecords } from './shared-jobs.mts';
import { report } from './briefs.mts';
import type { Args } from './args.mts';
import type { JobRecord } from './jobs.mts';
import type { SharedRecord } from './shared-jobs.mts';
import type { JobClaim } from '../../lib/core/types.mts';

// team: every job any instance shared, whoever started it, with its stage and who last moved it.
export const teamCommand: (args: Args) => void = ({ flags }) => {
  const start = decideTeamStart({ originExists: hasOrigin() });
  if (start.kind === 'refuse') fail(start.message);
  for (const line of decideTeam({ records: sharedRecords(), localIds: listJobIds(), json: flags.json }).lines) say(line);
};

/**
 * adopt <job>: resumes here a job another instance shared (E6.2). Copies its record into factory/jobs, cuts its
 * worktree from the shared work, and with team.claim takes over the ticket's claim, which needs --force while the
 * other instance's claim is live. The job then moves as if it had started here.
 */
export const adoptCommand: (args: Args) => void = ({ _, flags }) => {
  const id = _[0];
  // job.json is looked for only under a job id, and origin asked only when the job is not here: in every other case
  // the decision refuses before it reads the answer, so neither runs for nothing (and jobDir never sees a bad id).
  const here = isJobId(id) && jobFileExists(id, 'job.json');
  const start = decideAdoptStart(id, { here, originExists: isJobId(id) && !here ? hasOrigin() : false });
  if (start.kind === 'refuse') fail(start.message);
  const found = decideAdoptRecord(start.id, sharedRecords(), { claimOn: Boolean(dig(cfg, 'team', 'claim')), trackerEnabled: tracker.enabled, leased: Boolean(process.env.FACTORY_LEASE), self: SELF });
  if (found.kind === 'refuse') fail(found.message);
  const { record, job } = found;
  const me = instanceName();
  let claim: JobClaim | null = null;
  if (found.claim.kind === 'read-comments') {
    const issue = found.claim.issue;
    const read = attempt(() => tracker.comments(issue));
    const step = decideAdoptClaim({ id: start.id, issue, me, force: flags.force, read, now: Date.now(), claimHours: claimHours() });
    if (step.kind === 'refuse') fail(step.message);
    if (step.release) releaseClaim(step.issue, step.release);
    claim = takeClaim(step.issue);
  }
  const live = placeShared(record, job);
  const finish = decideAdoptFinish({ id: start.id, shared: record.shared, live, branch: job.branch, claim, at: new Date().toISOString() });
  job.adoptedFrom = finish.adoptedFrom;
  if (finish.claim.kind === 'set') job.claim = finish.claim.claim;
  else delete job.claim;
  saveJob(job);
  report(job, finish.message);
};

/**
 * Writes a shared record's files into factory/jobs/<id> and, for a job still running, fetches its work into its branch
 * and cuts its worktree at this checkout's path; sets record.job.worktree to match. Returns whether the job is running.
 * The caller saves the job.
 */
function placeShared(record: SharedRecord, job: JobRecord): boolean {
  const { id } = record;
  const placement = decidePlacement(id, job);
  if (placement.kind === 'live') {
    const fetched = decidePlacementStep(id, 'fetch', gitTry(placement.fetch));
    if (fetched.kind === 'refuse') fail(fetched.message);
    job.worktree = resolve(ROOT, cfg.worktreeDir, id);
    makeDir(resolve(ROOT, cfg.worktreeDir));
    const added = decidePlacementStep(id, 'worktree', gitTry(['worktree', 'add', job.worktree, job.branch]));
    if (added.kind === 'refuse') fail(added.message);
  } else job.worktree = null;
  makeDir(jobDir(id));
  for (const name of sharedJobFiles(gitTry(['ls-tree', '--name-only', record.ref]).out)) {
    writeJobFileAsIs(id, name, gitRaw(['show', `${record.ref}:${name}`]).out);
  }
  return placement.kind === 'live';
}

/**
 * restore: brings back every job this instance shared and this checkout lacks (E6.4). A CI runner starts each run from
 * a fresh clone; with team.share on and a fixed FACTORY_INSTANCE, a run picks up where the last one stopped. The
 * jobs keep their claims: they are this instance's own.
 */
export const restoreCommand: (args: Args) => void = () => {
  const shareOn = Boolean(dig(cfg, 'team', 'share'));
  // origin is asked only with team.share on, the one case the decision reads its answer in.
  const start = decideRestoreStart({ shareOn, originExists: shareOn ? hasOrigin() : false });
  if (start.kind === 'refuse') fail(start.message);
  const me = instanceName();
  const here = listJobIds();
  const decision = decideRestore({ records: sharedRecords(), me, here });
  for (const { record, job } of decision.jobs) {
    placeShared(record, job);
    saveJob(job);
  }
  say(decision.message);
};

/** record <job> republishes one job's record now; record --pending retries every record a failed push left pending. */
export const recordCommand: (args: Args) => void = ({ _, flags }) => {
  const start = decideRecordStart({ enabled: RECORDS.enabled, pending: flags.pending });
  if (start.kind === 'report') return say(start.message);
  const ref = _[0];
  const decision = decideRecord({ pending: flags.pending, ref, jobs: start.kind === 'list-pending' ? listJobs() : ref === undefined ? [] : [loadJob(ref)], self: SELF });
  if (decision.kind === 'refuse') fail(decision.message);
  if (decision.kind === 'report') return say(decision.message);
  for (const job of decision.jobs) say(recordLine(job.id, publishRecord(asJob(job))));
};
