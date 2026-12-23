// Part of factory/lib/core.mts, split by area: the commands area (#588), what the gate command of the job program
// decides (factory/cli/job/gate.mts): whether it runs, what the gate run is told after a base merge, what is recorded
// on the job from the run, and what a pass, a missing spec or a failure does next. The run itself is in
// gate-run.mts and gate-checks.mts, the base merge and a failure in gate-base.mts, the routing of a pass in
// gate-route.mts. The command acts between these phases (the merge, the run, the re-route), so each takes what the
// one before it did. Callers import from core.mts.
import { BENCH_COMMAND, renderResolvedConflicts } from '../gate/index.mts';
import { detectedSloppy } from '../spend/index.mts';
import { gateRerouteComment } from './gate-route.mts';
import type { RenderedFile } from '../gate/index.mts';
import type { RerouteAdded } from '../routing/index.mts';
import type { DetectedSloppy } from '../spend/index.mts';
import type { Probe } from '../spec/index.mts';
import type { CommandJob, Refusal } from './feedback.mts';
import type { GateRunRecord } from './gate-file.mts';

/** A job as the gate command reads it: a CommandJob with the ref its branch merges into. */
type GateJob = CommandJob & { readonly baseRef: string };

/** Decides whether the gate runs: only on a job in build or gate (stageRefusal) whose worktree is there; it then writes gate-<round>.md. */
export function decideGateStart(job: CommandJob, input: { readonly stageRefusal: string | null; readonly worktreeExists: boolean }): Refusal | { readonly kind: 'gate'; readonly file: string } {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  if (job.worktree === null || !input.worktreeExists) return { kind: 'refuse', message: `Worktree is missing: ${job.worktree}` };
  return { kind: 'gate', file: `gate-${job.round}.md` };
}

/** What the gate run is told after the base was merged: the intro of its file, the base it merged, and the resolved conflicts' section first. */
export interface GateRunOptions {
  readonly intro?: string;
  readonly base?: string;
  readonly sections?: readonly string[];
}

/** What the base merge did: whether the gate merged the base, its tip, and the conflicts it resolved itself (null when there were none), regenerated or not. */
export interface GateMerged {
  readonly merged: boolean;
  readonly target: string;
  readonly resolved: readonly RenderedFile[] | null;
  readonly regenerated: boolean;
}

/** Decides what the gate run is told: nothing when no base was merged; otherwise that the base moved and was merged, and which conflicts the gate resolved. */
export function decideGateRunOptions(job: GateJob, m: GateMerged): GateRunOptions {
  if (!m.merged) return {};
  const how = m.regenerated
    ? `lists and generated files the factory resolves itself, so the gate resolved them, regenerating the bench files with \`node ${BENCH_COMMAND.script}\` on the merged code;`
    : 'lists the factory resolves itself, so the gate resolved them;';
  const intro = `The base moved: the factory merged ${job.baseRef} at ${m.target.slice(0, 7)} into the branch before the gate.\n\n${m.resolved ? `Its conflicts lay only in ${how} they are listed under "Base conflicts the gate resolved".\n\n` : ''}`;
  return { intro, base: m.target, sections: m.resolved ? [renderResolvedConflicts([...m.resolved])] : [] };
}

/** What the gate command reads of its run (runGate). */
export interface GateRunFacts {
  readonly pass: boolean;
  readonly problems: readonly string[];
  readonly record: GateRunRecord;
  readonly specProblem: Probe | null;
  readonly failure: { readonly evidence: readonly unknown[] };
  readonly runClaims: unknown;
  readonly citations: unknown;
}

/** A mistake the gate records on the job. */
export interface GateMistake {
  readonly stage: 'spec' | 'build';
  readonly kind: 'gate-spec' | 'gate-failure';
  readonly detail: string;
}

/** What follows a gate run once its record is kept: the re-route of a pass, a missing spec for a person, or a failure. */
export type GateNext =
  | { readonly kind: 'pass' }
  | { readonly kind: 'spec'; readonly mistake: GateMistake; readonly reason: string; readonly message: string }
  | { readonly kind: 'fail'; readonly mistake: GateMistake; readonly sloppy: DetectedSloppy[] };

/** What the gate records from its run, in order: job.lastGate, the build note's unbacked run claims and contradicted citations, then what follows. */
export interface GateOutcome {
  readonly lastGate: Record<string, unknown>;
  readonly runClaims: DetectedSloppy[];
  readonly citations: DetectedSloppy[];
  readonly then: GateNext;
}

/** A resolved file as the gate record keeps it: its path and kind, and what the gate did to it. */
function recordOf(f: RenderedFile): Record<string, unknown> {
  return f.how === 'regenerate' ? { path: f.path, kind: f.kind, regenerated: true, conflicted: f.conflicted }
    : f.how === 'headline' ? { path: f.path, kind: f.kind, blocks: f.blocks.map(({ start, end }) => ({ start, end })), rewritten: f.rewritten.map((w) => w.line), headline: f.headline }
      : { path: f.path, kind: f.kind, blocks: f.blocks.map(({ start, end, resolved: names }) => ({ start, end, resolved: names })) };
}

/**
 * Decides what the gate records from its run: the gate record as job.lastGate (with the merge of the base and the
 * files it resolved, when it merged one), the build note's sloppy work, and what follows: a pass is re-routed; a
 * missing spec is not the builder's to fix, so a person sends it back to the spec writer; any other failure is the
 * builder's mistake.
 */
export function decideGateOutcome(job: CommandJob, m: GateMerged, run: GateRunFacts): GateOutcome {
  const { record } = run;
  const resolvedRecord = m.resolved && { resolved: m.resolved.map(recordOf) };
  const lastGate = m.merged ? { ...record, merged: { base: m.target, commit: record.head, ...resolvedRecord } } : { ...record };
  const runClaims = detectedSloppy('run-claims', { document: 'build-note', claims: run.runClaims });
  const citations = detectedSloppy('citations', { document: 'build-note', contradicted: run.citations });
  if (run.pass) return { lastGate, runClaims, citations, then: { kind: 'pass' } };
  if (run.specProblem) {
    // The builder cannot fix a missing spec, so this is not a gate failure: a person sends it back to the spec writer.
    const { message, rule } = run.specProblem;
    return { lastGate, runClaims, citations, then: { kind: 'spec', mistake: { stage: 'spec', kind: 'gate-spec', detail: message }, reason: `${message} Send it back: feedback ${job.id} "<guidance>" --to spec.`, message: `Gate stopped: ${rule}.` } };
  }
  return {
    lastGate, runClaims, citations,
    then: { kind: 'fail', mistake: { stage: 'build', kind: 'gate-failure', detail: run.problems.map((p) => p.split('\n')[0]).join(' | ') }, sloppy: detectedSloppy('build-note', { problems: run.failure.evidence }) },
  };
}

/** What a passing gate does after its re-route: back to design (with the ticket comment), or on to review (commenting only when it added a reviewer). */
export type GatePassed =
  | { readonly kind: 'redesign'; readonly comment: string; readonly message: string }
  | { readonly kind: 'review'; readonly changes: { readonly verdicts: Record<string, unknown>; readonly gateSignatures: readonly never[] }; readonly comment: string | null; readonly message: string };

/**
 * Decides what a passing gate does once re-routed: a build that touched a surface the plan did not cover goes back
 * to design; otherwise the round's verdicts start empty, the failure signatures are cleared and the job moves to
 * review. The message says which base conflicts the gate resolved itself and which reviewers the re-route added.
 */
export function decideGatePassed(job: CommandJob, m: GateMerged, added: RerouteAdded): GatePassed {
  const { resolved } = m;
  const names = added.reviewers.map((r) => r.name).join(', ');
  const lists = resolved?.filter((f) => f.how === 'text').length;
  const regen = resolved?.filter((f) => f.how !== 'text').map((f) => f.path).join(', ');
  const itself = !resolved ? ''
    : m.regenerated ? ` Resolved base conflicts itself: ${lists ? `${lists} import list(s); ` : ''}regenerated ${regen}.`
      : ` Resolved base conflicts in ${resolved.length} import list(s) itself.`;
  const rerouted = names ? ` Re-routed: added ${names}.` : '';
  if (added.redesign) {
    const back = added.redesign.surfaces.map((s) => s.name).join(', ');
    return { kind: 'redesign', comment: gateRerouteComment(job, added), message: `Gate PASSED, but the build touched ${back}, which the plan did not cover: sent back to design.${itself}${rerouted}` };
  }
  return {
    kind: 'review',
    changes: { verdicts: { ...job.verdicts, [job.round]: {} }, gateSignatures: [] },
    comment: names ? gateRerouteComment(job, added) : null,
    message: `Gate PASSED.${itself}${rerouted}`,
  };
}
