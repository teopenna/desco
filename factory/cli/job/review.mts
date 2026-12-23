// Part of the job program (factory/cli/job.mts): the verdict command: recording a reviewer's verdict (#582). What it
// decides, the review loop brake included, is a set of pure functions in factory/lib/core/commands/review.mts (#588);
// the command loads the job, gathers the facts each phase needs, and applies each decision in the order it gives.
import {
  decideApproveHost,
  decideApproveHostPinned,
  decideApproveHostStart,
  decideCodeDecisionClear,
  decidePushRefusedPin,
  decidePushRefusedRemote,
  decidePushRefusedStart,
  decideVerdictApprover,
  decideVerdictEscalation,
  decideVerdictRecord,
  decideVerdictReview,
  decideVerdictStart,
  verdictCitedPaths,
} from '../../lib/core.mts';
import {
  ROOT,
  gitRaw,
  jobDir,
  writeJobFile,
} from '../../lib/env.mts';
import {
  jobFileExists,
  jobFilePath,
  readJobFile,
  removeJobFile,
} from '../../lib/job-files.mts';
import { tail } from '../../lib/checks.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg, codeHost, fail } from './session.mts';
import { loadJob, readJobText } from './jobs.mts';
import { isAncestor, touchedPaths } from './git.mts';
import { comment } from './host-text.mts';
import { blockJob, recordMistake, recordSloppy, refuseSloppy, stageRefusal, transition } from './transition.mts';
import { openPr } from './records.mts';
import { report } from './briefs.mts';
import { citedBlobs } from './gate-run.mts';
import { budgetSize, hostFacts, moveHead, pinRemote, remoteHead, waitFacts } from './host-merge.mts';
import type { CitationFacts, HostApproval, HostMoveHead, PushBlock, PushFailure, PushMoveHead } from '../../lib/core/commands/index.mts';
import type { Args } from './args.mts';
import type { JobRecord } from './jobs.mts';

export const verdictCommand: (args: Args) => void = ({ _, flags }) => {
  const job = loadJob(_[0]);
  const start = decideVerdictStart(job, { stageRefusal: stageRefusal(job, 'review'), name: _[1], verdict: _[2] });
  if (start.kind === 'refuse') fail(start.message);
  const { name, verdict, file } = start;
  // A missing file is not read: the decision refuses it.
  const text = jobFileExists(job.id, file) ? readJobFile(job.id, file) : null;
  const review = decideVerdictReview(job, { name, verdict, file, text, dir: jobDir(job.id) });
  if (review.kind === 'refuse-sloppy') refuseSloppy(job, review.found, review.message);
  // The tree and the cited blobs are read only when the decision checks the citations at a head.
  const citations = review.citationsAt === null ? null : citationFacts(job, review.citationsAt, review.text);
  const decision = decideVerdictRecord(job, { name, verdict, file, text: review.text, summary: flags.summary, citations, cfg, now: Date.now() });
  if (decision.sloppy) recordSloppy(job, decision.sloppy);
  job.verdicts[decision.verdicts.round] = decision.verdicts.entries;
  if (decision.mistake) recordMistake(job, decision.mistake.stage, decision.mistake.kind, decision.mistake.detail);
  if (decision.reviewSignatures) job.reviewSignatures = decision.reviewSignatures;
  const then = decision.then;
  if (then.kind === 'wait') return report(job, then.message);
  if (then.kind === 'approve') {
    job.reviewSignatures = then.reviewSignatures;
    return approve(job);
  }
  if (then.kind === 'stall') {
    recordSloppy(job, then.sloppy);
    blockJob(job, then.reason);
    return report(job, then.message);
  }
  if (then.kind === 'exhausted') {
    blockJob(job, then.reason);
    return report(job, then.message);
  }
  comment(job, then.comment);
  job.round = then.round;
  transition(job, 'build', then.note);
  report(job, then.message);
};

/** The citation facts at `head`, in the order they were always read: the tree, the paths the job changed, the cited blobs. */
function citationFacts(job: JobRecord, head: string, text: string): CitationFacts {
  const tree = gitRaw(['ls-tree', '-r', '-z', '--full-tree', '--name-only', head]);
  const files = tree.ok ? tree.out.split('\0').filter(Boolean) : null;
  const changed = touchedPaths(job);
  return { files, changed, blobs: citedBlobs(head, verdictCitedPaths(text, files), ROOT) };
}

/** Every reviewer passed: clear an earlier code decision, open the pull request, ask the host, and run the approver or escalate. */
function approve(job: JobRecord): void {
  const clear = decideCodeDecisionClear(job, readJobText(jobFilePath(job.id, 'decision.md')));
  if (clear.removeFile) try { removeJobFile(job.id, 'decision.md'); } catch { /* the next verdict tries again */ }
  if (clear.dropApproval) delete job.approval;
  try { openPr(job); } catch (e) {
    return pushRefused(job, e);
  }
  delete job.hostCheck;
  const host = askHost(job);
  if (host.kind === 'move-head') return report(job, moveHead(job, host.decision, false));
  if (host.hostCheck) job.hostCheck = host.hostCheck;
  transition(job, 'approve');
  comment(job, host.comment);
  const approver = decideVerdictApprover(job, { files: touchedPaths(job), size: budgetSize(job), cfg });
  if (approver.kind === 'report') return report(job, approver.message);
  // A rule already needs a human, so the approver does not run: the factory writes its own decision.md.
  let writeError: { code: unknown } | null = null;
  try { writeJobFile(job, approver.file.name, approver.file.content); } catch (e) { writeError = { code: dig(e, 'code') }; }
  const escalation = decideVerdictEscalation(job, { reasons: approver.reasons, writeError, now: Date.now() });
  job.approval = { ...escalation.approval, escalations: [...escalation.approval.escalations] };
  blockJob(job, escalation.reason, escalation.waitingFor);
  report(job, escalation.message);
}

/** openPr threw: read and pin the remote head when the decision asks, then move the head or block the job. */
function pushRefused(job: JobRecord, e: unknown): void {
  const failure = { push: Boolean(dig(e, 'push')), message: String(dig(e, 'message')), detailTail: tail(String(dig(e, 'detail')), 5) };
  const start = decidePushRefusedStart(job, failure);
  const step = start.kind === 'block' ? start : pinRefusedPush(job, failure);
  if (step.kind === 'move-head') return report(job, moveHead(job, step.decision, false, step.prefix));
  blockJob(job, step.reason, step.waitingFor);
  report(job, step.message);
}

/** After a refused push: read the remote head and, when the decision asks, pin it. */
function pinRefusedPush(job: JobRecord, failure: PushFailure): PushMoveHead | PushBlock {
  const remote = remoteHead(job);
  // Whether the remote descends from the gated head is asked only of a head that was read, the one case it is used in.
  const pinned = decidePushRefusedRemote(failure, { head: remote, ancestor: remote ? isAncestor(remote, String(job.lastGate?.head)) : null });
  return pinned.kind === 'block' ? pinned : decidePushRefusedPin(failure, pinRemote(job, pinned.remote));
}

/** The host's answer on an approved job: read it and pin the remote head when the decisions ask. */
function askHost(job: JobRecord): HostApproval | HostMoveHead {
  const start = decideApproveHostStart(job, { codeHostEnabled: codeHost.enabled });
  if (start.kind === 'approve') return start;
  const view = hostFacts(job);
  const host = decideApproveHost(job, { view, wait: waitFacts(job, null), cfg, now: Date.now() });
  if (host.kind === 'approve') return host;
  return decideApproveHostPinned(job, { view, pin: pinRemote(job), now: Date.now() });
}
