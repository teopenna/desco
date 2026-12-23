// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// The next step as NEXT: prose (renderNextStep), and the retro hand-off. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import type { NextStep } from './step.mts';
import { SURFACES, TYPES } from '../config/index.mts';
import { CUSTOM_REVIEWER_AGENT } from '../routing/index.mts';
import { HOST_WATCH_SLICE_MS } from '../host.mts';
import { RESUME_REASON_TEXT } from '../spend/index.mts';
import { lookup } from '../values.mts';

export const fmtTokens = (n: number): string => (n < 1000 ? String(n) : n < 1e6 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`);

// ---------------------------------------------------------------- the step as NEXT: prose

/** How the job script is run, and where the job folders are. */
export interface NextContext {
  self: string;
  jobsDir: string;
}

/** What each follow-up command's `then:` line adds after `<command> <job>`. */
const THEN_FLAGS: Readonly<Record<string, string>> = {
  intake: ` --decision <accept|reject|needs-info|split> --risk <low|medium|high> --type <${TYPES.join('|')}> --pain <low|high> --surfaces <csv of ${SURFACES.join(',')}> --reason "<one line>"`,
  grill: ' --result <clear|revise|ask> --summary "<one line>"',
  approve: ' --decision <merge|escalate> --reason "<one line>"',
};

/** Where an agent works, as the context line names it. */
interface WhereFields {
  jobDir?: string | undefined;
  worktree?: string | null | undefined;
  round?: number | undefined;
  specRound?: number | undefined;
}

const contextLine = (s: WhereFields, specRound: boolean): string => `Job dir: ${s.jobDir} | Worktree: ${s.worktree} | Round: ${s.round}${specRound ? ` | Spec round: ${s.specRound}` : ''}`;

/** The retro hand-off: the jobs it covers and the model, and for a one-job hand-off where that job is. */
export interface RetroHandoff extends WhereFields {
  ids: readonly (string | undefined)[];
  model: string;
}

/**
 * The retro hand-off: `{ ids, model, jobDir, worktree, round }` (the last three for a one-job hand-off). `ctx` is
 * `{ self, jobsDir }`: how the job script is run, and where the job folders are.
 */
export function renderRetroHandoff(h: RetroHandoff, ctx: NextContext): string {
  const agent = `NEXT: delegate to agent "factory-retro" (model ${h.model})`;
  if (h.ids.length === 1) return `${agent}. ${contextLine(h, false)}\n      then: ${ctx.self} learned ${h.ids[0]}`;
  return `${agent} for a batch of ${h.ids.length} jobs. Jobs dir: ${ctx.jobsDir} | Jobs: ${h.ids.join(' ')}\n      then: ${ctx.self} learned <each id after jobs= in the retro's RESULT line, separated by spaces>`;
}

/** The NEXT:, WAITING ON HUMAN, DONE: or TRACKING: prose of a nextStep result; `ctx` is `{ self, jobsDir }`. */
export function renderNextStep(s: NextStep, ctx: NextContext): string {
  const self = ctx.self;
  if (s.kind === 'command') {
    if (s.command.name === 'gate') return `NEXT: ${self} gate ${s.job}   (${s.why === 'head-moved' ? 'the branch moved after review, so the new head is gated again' : 'a previous gate run was interrupted'})`;
    // nextStep gives every merge step its host checks.
    const names = s.hostChecks?.blockers ? s.hostChecks.blockers.join(', ') : 'checks the host has not reported yet';
    const until = s.hostChecks?.until ? `, until ${s.hostChecks.until} at the latest` : '';
    return `NEXT: ${self} merge ${s.job}   (the host's checks are still running: ${names}; each run waits up to ${HOST_WATCH_SLICE_MS / 60_000} minutes${until})`;
  }
  if (s.kind === 'agents' && s.parallel) {
    const list = s.tasks.map((t) => `"${t.agent}"${t.agent === CUSTOM_REVIEWER_AGENT ? ` as ${t.reviewer}` : ''} (model ${t.model}, ${t.range ? `range ${t.range}` : 'whole diff'})`).join(', ');
    return `NEXT: delegate to these reviewer agents, in parallel if your harness can: ${list}. ${contextLine(s, false)}\n      after each: ${self} verdict ${s.job} <reviewer> <pass|fail> --summary "<one line>"`;
  }
  if (s.kind === 'agents') {
    const [t] = s.tasks;
    const fresh = `delegate to agent "${t.agent}" (model ${t.model}). ${contextLine(s, s.stage === 'spec' || s.stage === 'grill')}`;
    const c = s.continueRun;
    const why = s.freshReason === null ? null : RESUME_REASON_TEXT[s.freshReason];
    const head = c
      ? `NEXT: continue agent run ${c.agentRun} of "${t.agent}" if your harness can, else ${fresh} (last run ${c.idleMinutes} min ago, context ${fmtTokens(c.contextTokens)} tokens)`
      : `NEXT: ${fresh}${why ? ` (fresh: ${why})` : ''}`;
    const flags = lookup(THEN_FLAGS, t.followUp.command) ?? '';
    return `${head}\n      then: ${self} ${t.followUp.command} ${s.job}${flags}`;
  }
  if (s.kind === 'human') {
    const id = s.job;
    return `WAITING ON HUMAN (${s.waitingFor || 'guidance'}): ${s.reason || 'no reason recorded'}\n      human says go:      ${self} approve-human ${id}\n      human wants changes: ${self} feedback ${id} "<what they said>"\n      human says drop it:  ${self} reject ${id} --reason "<why>"`;
  }
  const r = s.retro;
  let retro = null;
  if (r) {
    const done = `DONE: job is ${s.stage}, and ${r.because}.`;
    retro = !r.due
      ? `${done} It waits for a retro batch (${r.pending} of ${r.size} pending; /factory learn runs one now).`
      : `${done}\n      ${renderRetroHandoff(r.size === 1 ? { ...s, ids: [s.job], model: r.model } : { ids: r.ids, model: r.model }, ctx)}`;
  }
  const t = s.tracking;
  if (!t) return retro || `DONE: job is ${s.stage}.`;
  const line = t.open ? `TRACKING: split into ${t.count} local jobs. ${t.summary}. Children start through queue.` : `DONE: split into ${t.count} local jobs, all settled: ${t.summary}.`;
  return retro ? `${retro}\n${line}` : line;
}
