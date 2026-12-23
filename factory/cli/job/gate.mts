// Part of the job program (factory/cli/job.mts): the gate command (#582). What it decides is a set of pure functions in
// factory/lib/core/commands/gate.mts and gate-base.mts (#588): the command loads the job, merges a moved base, runs the
// gate and re-routes a pass, applying each decision in the order it gives.
import {
  BENCH_MARKERS,
  decideGateBaseStart,
  decideGateConflict,
  decideGateOutcome,
  decideGatePassed,
  decideGateRunOptions,
  decideGateStart,
  renderedFiles,
  reworkSloppy,
  unattributedCommits,
} from '../../lib/core.mts';
import {
  gitTry,
  saveJob,
} from '../../lib/env.mts';
import { pathExists } from '../../lib/job-files.mts';
import { fail } from './session.mts';
import { loadJob, worktreeOf } from './jobs.mts';
import { comment } from './host-text.mts';
import { blockJob, recordMistake, recordSloppy, stageRefusal, transition } from './transition.mts';
import { report } from './briefs.mts';
import { adoptAttribution, readAttribution, runGate } from './gate-run.mts';
import { gateBaseConflict, gateBaseFacts, gateConflictFacts, gateFailed, regenerateBench, resolveGateConflict, restoreGateWrites, stageZeroPaths } from './gate-base.mts';
import { recordPanel, reworkScopeFacts } from './gate-panel.mts';
import { applyReroute } from './gate-reroute.mts';
import type { RenderedFile } from '../../lib/core/gate/index.mts';
import type { Args } from './args.mts';

export const gateCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  const refusal = stageRefusal(job, 'build', 'gate');
  // The worktree is looked for only once the stage allows the gate.
  const start = decideGateStart(job, { stageRefusal: refusal, worktreeExists: refusal === null && job.worktree !== null && pathExists(job.worktree) });
  if (start.kind === 'refuse') fail(start.message);
  const { file } = start;
  transition(job, 'gate');
  saveJob(job);
  adoptAttribution(job);
  // A base that moved since the build is merged first, unless a commit the job added fails the attribution check, so the checks and the reviewers see what will merge.
  const { target, facts } = gateBaseFacts(job);
  const unattributed = unattributedCommits(readAttribution(job)).length;
  const base = decideGateBaseStart(job, { facts, unattributed });
  let resolved: RenderedFile[] | null = null;
  let regenerated = false;
  if (base.kind === 'merge') {
    // diff3 markers carry the base section, so the classifier can tell a name one side removed from one the other added.
    const m = gitTry(['-c', 'merge.conflictStyle=diff3', 'merge', '--no-ff', '-m', base.message, target], worktreeOf(job));
    if (!m.ok) {
      const conflicted = gateConflictFacts(worktreeOf(job));
      const d = decideGateConflict({ facts, conflicted, bench: stageZeroPaths(worktreeOf(job), BENCH_MARKERS) });
      if (d.kind === 'send-back') return gateBaseConflict(job, file, target, m, { paths: d.paths, tried: d.tried });
      if (d.kind === 'throw') throw new Error(d.message);
      regenerated = d.kind === 'regenerate';
      const done = d.kind === 'regenerate' ? regenerateBench(job, d.resolution) : d.done;
      const r = done.ok ? resolveGateConflict(job, target, done, base.message) : done;
      if (!r.ok) {
        if (regenerated) restoreGateWrites(worktreeOf(job));
        return gateBaseConflict(job, file, target, m, { paths: d.paths, tried: r.why });
      }
      if (!done.ok) return undefined;
      resolved = renderedFiles(done.files);
    }
  }
  const merged = { merged: base.kind === 'merge', target, resolved, regenerated };
  const run = runGate(job, file, 'Gate', decideGateRunOptions(job, merged));
  const outcome = decideGateOutcome(job, merged, run);
  job.lastGate = outcome.lastGate;
  recordSloppy(job, outcome.runClaims);
  recordSloppy(job, outcome.citations);
  const then = outcome.then;
  if (then.kind === 'pass') {
    const passed = decideGatePassed(job, merged, applyReroute(job, file, run.files));
    if (passed.kind === 'redesign') {
      comment(job, passed.comment);
      return report(job, passed.message);
    }
    recordPanel(job, file, target);
    recordSloppy(job, reworkSloppy(reworkScopeFacts(job)), { oncePerRound: true });
    Object.assign(job, passed.changes);
    transition(job, 'review');
    if (passed.comment !== null) comment(job, passed.comment);
    return report(job, passed.message);
  }
  if (then.kind === 'spec') {
    recordMistake(job, then.mistake.stage, then.mistake.kind, then.mistake.detail);
    blockJob(job, then.reason);
    return report(job, then.message);
  }
  recordMistake(job, then.mistake.stage, then.mistake.kind, then.mistake.detail);
  recordSloppy(job, then.sloppy);
  gateFailed(job, file, '', run.failure);
};
