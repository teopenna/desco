// Part of factory/lib/core.mts, split by area: the commands area (#588), what the intake and split commands of the job
// program decide: intake's decision on a new job, and a decompose run's tickets filed on the tracker or kept as local
// tickets. Filing a ticket returns its number, which the next ticket's body names, so the tracker split decides in
// phases, one ticket at a time. The policy itself is acceptedPlan (plan.mts) and validateTickets and filedChild
// (tickets.mts); these only say what follows from them. Callers import from core.mts.
import { RISKS, SURFACES, TYPES } from '../config/index.mts';
import { acceptedPlan, designTriggerText } from '../plan.mts';
import { filedChild, jobFiles, validateTickets } from '../tickets.mts';
import { recurrenceComment } from '../text/index.mts';
import { ticketRef } from '../base.mts';
import { dig, isOneOf, isPlain } from '../values.mts';
import type { Config, JobType, Risk, Surface } from '../config-types.mts';
import type { AcceptedFields } from '../plan.mts';
import type { TicketId } from '../tickets.mts';
import type { CommandJob, FlagInput, Refusal } from './feedback.mts';
import type { ListedCommandJob } from './create.mts';

/** A label to take off a ticket. */
export interface LabelRemoval {
  readonly issue: TicketId;
  readonly label: string;
}

/** What the intake command reads: the stage refusal (stageRefusal(job, 'intake')), its flags (`reason` as flagText reads it), whether intake.md exists in the job folder, the folder, whether the tracker is on, and the config. */
export interface IntakeInput {
  readonly stageRefusal: string | null;
  readonly decision: FlagInput;
  readonly risk: FlagInput;
  readonly type: FlagInput;
  readonly pain: FlagInput;
  readonly surfaces: FlagInput;
  readonly reason: string | undefined;
  readonly intakeExists: boolean;
  readonly dir: string;
  readonly trackerEnabled: boolean;
  readonly cfg: Config;
}

/** An accepted job's classification, as the flags gave it. */
export interface IntakeClassification {
  readonly type: JobType;
  readonly risk: Risk;
  readonly pain: 'low' | 'high';
  readonly surfaces: readonly Surface[];
}

/**
 * intake's decision, each applied in its order: a refusal; split (the move to decompose with `note`, the report); reject
 * (the move to rejected with `note`, the worktree cleaned up, the comment, the label removed when there is one, the
 * report); needs-info (the job blocked waiting for answers, the report); or accept (the lesson set made for the
 * classification, then decideIntakePlan).
 */
export type IntakeDecision =
  | Refusal
  | { readonly kind: 'split'; readonly note: string; readonly message: string }
  | { readonly kind: 'reject'; readonly note: string; readonly comment: string; readonly removeLabel: LabelRemoval | null; readonly message: string }
  | { readonly kind: 'needs-info'; readonly reason: string; readonly waitingFor: 'answers'; readonly message: string }
  | { readonly kind: 'accept'; readonly classification: IntakeClassification };

/**
 * Decides what the intake agent's decision does to a job in intake: split sends it to decompose, reject ends it,
 * needs-info blocks it for answers, and accept checks the classification (--risk, --type, --pain, --surfaces) and that
 * the intake agent wrote intake.md before the plan is made.
 */
export function decideIntake(job: CommandJob, input: IntakeInput): IntakeDecision {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  const { decision, risk, reason } = input;
  const pain = input.pain || 'low';
  if (!isOneOf(['accept', 'reject', 'needs-info', 'split'], decision)) return { kind: 'refuse', message: '--decision must be accept, reject, needs-info or split' };
  if (decision === 'split') return { kind: 'split', note: reason || 'Too big for one job', message: 'Too big for one job. It will be split into tickets.' };
  if (decision === 'reject') {
    return {
      kind: 'reject',
      note: reason || 'Rejected at intake',
      comment: `rejected at intake. ${reason || ''}`,
      removeLabel: job.issue && input.trackerEnabled ? { issue: job.issue, label: input.cfg.label } : null,
      message: 'Rejected.',
    };
  }
  if (decision === 'needs-info') return { kind: 'needs-info', reason: `Intake needs more information: ${reason || 'see intake.md'}`, waitingFor: 'answers', message: 'Blocked for more information.' };
  if (!isOneOf(RISKS, risk)) return { kind: 'refuse', message: `--risk must be one of ${RISKS.join(', ')}` };
  const { type } = input;
  if (!isOneOf(TYPES, type)) return { kind: 'refuse', message: `--type must be one of ${TYPES.join(', ')}` };
  if (!isOneOf(['low', 'high'] as const, pain)) return { kind: 'refuse', message: '--pain must be low or high' };
  const named = String(input.surfaces || '').split(',').map((s) => s.trim()).filter(Boolean);
  const surfaces = named.filter((s): s is Surface => isOneOf(SURFACES, s));
  const unknown = named.filter((s) => !isOneOf(SURFACES, s));
  if (unknown.length) return { kind: 'refuse', message: `Unknown surfaces: ${unknown.join(', ')}. Allowed: ${SURFACES.join(', ')}` };
  if (!input.intakeExists) return { kind: 'refuse', message: `intake.md is missing from ${input.dir}. The intake agent must write it before the job is accepted.` };
  return { kind: 'accept', classification: { type, risk, pain, surfaces } };
}

/** What the accepted plan reads: the classification, issue.md and intake.md as jobText read them, every job, the reason, the config and the time. */
export interface IntakePlanInput {
  readonly classification: IntakeClassification;
  readonly issue: string | false | null;
  readonly intake: string | false | null;
  readonly jobs: readonly ListedCommandJob[];
  readonly reason: string | undefined;
  readonly cfg: Config;
  readonly now: number;
}

/** A field an earlier plan may have left that this one removes. */
export type StaleIntakeField = 'recurrence' | 'reviewerYield' | 'classifiedBy';

/** An accepted job's plan, applied in this order: the fields assigned, the stale fields removed, the move to `stage` with `note`, the comment, the report. */
export interface IntakePlan {
  readonly fields: AcceptedFields;
  readonly remove: readonly StaleIntakeField[];
  readonly stage: 'design' | 'spec';
  readonly note: string | undefined;
  readonly comment: string;
  readonly message: string;
}

/**
 * Decides the plan of an accepted job (acceptedPlan): its expected files from intake.md and issue.md, and the design
 * triggers' keywords from the issue's title and body, never its URL line (a repository named schema-change). A re-plan
 * drops the recurrence and the reviewers left out for low yield an earlier accept stored, when this one has none, and
 * the decompose agent's rating mark.
 */
export function decideIntakePlan(job: CommandJob, input: IntakePlanInput): IntakePlan {
  const { classification: c, issue } = input;
  const files = jobFiles({ intake: input.intake, issue });
  const url = typeof job.url === 'string' && job.url ? job.url : null;
  const issueText = typeof issue === 'string' ? issue.split('\n').filter((line) => line.trim() !== url).join('\n') : '';
  const history = { self: { id: job.id, issue: job.issue, sourceKey: typeof job.sourceKey === 'string' ? job.sourceKey : null }, jobs: input.jobs, at: new Date(input.now).toISOString() };
  const { stage, fields } = acceptedPlan({ type: c.type, risk: c.risk, pain: c.pain, surfaces: [...c.surfaces] }, input.cfg, files, issueText, history);
  const remove: StaleIntakeField[] = [];
  // A re-plan as another type drops the recurrence an earlier accept stored.
  if (!Object.hasOwn(fields, 'recurrence')) remove.push('recurrence');
  // Likewise the reviewers an earlier accept left out for low yield (#485).
  if (!Object.hasOwn(fields, 'reviewerYield')) remove.push('reviewerYield');
  // Re-planned by intake now, so no longer the decompose agent's rating.
  remove.push('classifiedBy');
  const forcedBy = designTriggerText(fields.plan.designTriggers);
  const left = fields.reviewerYield?.skipped ?? [];
  return {
    fields,
    remove,
    stage,
    note: input.reason,
    comment: `accepted as a **${c.type}**. Risk **${c.risk}**, touches: ${c.surfaces.join(', ') || 'nothing flagged'}. Pipeline: ${fields.plan.stages.join(' → ')}.${forcedBy ? ` Design forced by rule: ${forcedBy}.` : ''}${recurrenceComment(fields.recurrence ?? null)}`,
    message: `Accepted.${left.length ? ` Left out for low yield on this project (routing.yield): ${left.map((s) => `${s.name} (${s.fails} fail${s.fails === 1 ? '' : 's'} in ${s.runs} runs)`).join(', ')}.` : ''}`,
  };
}

/** Decides whether split can read tickets.json: only for a job in decompose (`stageRefusal`, stageRefusal(job, 'decompose')) whose folder (`dir`) holds it. */
export function decideSplitStart(input: { readonly stageRefusal: string | null; readonly ticketsExists: boolean; readonly dir: string }): Refusal | { readonly kind: 'read'; readonly file: 'tickets.json' } {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  if (!input.ticketsExists) return { kind: 'refuse', message: `tickets.json is missing from ${input.dir}. The decompose agent must write it.` };
  return { kind: 'read', file: 'tickets.json' };
}

/** A decompose ticket's rating, its four keys in their order. */
export interface TicketRating {
  readonly type: unknown;
  readonly risk: unknown;
  readonly pain: unknown;
  readonly surfaces: unknown[];
}

/** One ticket of tickets.json as split files it: its key as tickets.json holds it and as text, its title, body, dependencies and rating (undefined: none). */
export interface SplitTicket {
  readonly key: unknown;
  readonly name: string;
  readonly title: string;
  readonly body: string;
  readonly dependsOn: readonly unknown[];
  readonly rated: TicketRating | undefined;
}

/** A local ticket as job.tickets keeps it. */
export interface LocalTicket {
  key: string;
  title: string;
  body: string;
  dependsOn: string[];
  classification?: TicketRating;
}

/** What split reads: tickets.json's text (or the message reading it threw), whether the tracker is on, and the config. */
export interface SplitInput {
  readonly tickets: { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: unknown };
  readonly trackerEnabled: boolean;
}

/**
 * split's decision once tickets.json is read: a refusal; a local split (job.tickets assigned, the move to split with
 * `note`, the worktree cleaned up, the report); or a tracker split (`changes` assigned, then each ticket filed in
 * dependency order, decideSplitTicket, and then decideSplitFiled).
 */
export type SplitDecision =
  | Refusal
  | { readonly kind: 'local'; readonly tickets: LocalTicket[]; readonly note: string; readonly message: string }
  | { readonly kind: 'tracker'; readonly issue: TicketId; readonly changes: { readonly children: Record<string, unknown>; readonly childClassifications: Record<string, unknown> }; readonly tickets: readonly SplitTicket[] };

/** A rating as tickets.json holds it, copied, or undefined when it is absent (validateTickets checked it). */
function ratingOf(c: unknown): TicketRating | undefined {
  if (c === undefined) return undefined;
  const surfaces = dig(c, 'surfaces');
  return { type: dig(c, 'type'), risk: dig(c, 'risk'), pain: dig(c, 'pain'), surfaces: Array.isArray(surfaces) ? [...surfaces] : [] };
}

/**
 * Decides what split does with the decompose agent's tickets: refused when tickets.json cannot be read, is not JSON or
 * fails validateTickets. A job with no ticket, or with the tracker off, keeps them as local tickets, unless a tracker
 * split a tracker failure interrupted already filed some (finishing it locally would build them twice). Otherwise they
 * are filed on the tracker; a hand-edited children or childClassifications that is not an object is replaced, so the
 * assignments can neither throw nor be lost.
 */
export function decideSplit(job: CommandJob, input: SplitInput): SplitDecision {
  let tickets: unknown;
  if (!input.tickets.ok) return { kind: 'refuse', message: `tickets.json is not valid JSON: ${input.tickets.message}` };
  try { tickets = JSON.parse(input.tickets.text); } catch (e) { return { kind: 'refuse', message: `tickets.json is not valid JSON: ${dig(e, 'message')}` }; }
  const { problems, order } = validateTickets(tickets);
  if (problems.length) return { kind: 'refuse', message: `tickets.json needs fixing:\n${problems.map((p) => `  - ${p}`).join('\n')}` };
  // validateTickets checked each ticket's shape: an object whose key, title and body read as text and whose dependsOn is a list.
  const listed: readonly unknown[] = Array.isArray(tickets) ? tickets : [];
  const ticketOf = (key: unknown): SplitTicket => {
    const t = listed.find((x) => dig(x, 'key') === key);
    const dependsOn = dig(t, 'dependsOn');
    return { key, name: String(key), title: String(dig(t, 'title')), body: String(dig(t, 'body')), dependsOn: Array.isArray(dependsOn) ? dependsOn : [], rated: ratingOf(dig(t, 'classification')) };
  };
  const { issue } = job;
  if (!issue || !input.trackerEnabled) {
    // A tracker split that a tracker failure interrupted already filed issues: finishing it locally would build them twice.
    const filed = Object.values(job.children || {});
    if (filed.length) return { kind: 'refuse', message: `Job ${job.id} already filed tickets on the tracker (${filed.map(ticketRef).join(', ')}); finish the split with GitHub on.` };
    return {
      kind: 'local',
      tickets: order.map((key) => {
        const { name, title, body, dependsOn, rated } = ticketOf(key);
        return { key: name, title, body, dependsOn: dependsOn.map(String), ...(rated === undefined ? {} : { classification: rated }) };
      }),
      note: `split into ${order.length} local tickets`,
      message: `Split into ${order.length} local tickets. They start through queue.`,
    };
  }
  // Ticket keys are read as own properties only: a key such as `constructor` is not inherited.
  const plain = (v: unknown): Record<string, unknown> => (isPlain(v) ? { ...v } : {});
  return { kind: 'tracker', issue, changes: { children: plain(job.children), childClassifications: plain(job.childClassifications) }, tickets: order.map(ticketOf) };
}

/** The ticket a key's child was filed as, read as an own property of `children` only. */
const issueOf = (children: Readonly<Record<string, unknown>>, k: unknown): unknown => (Object.hasOwn(children, String(k)) ? children[String(k)] : undefined);

/** A ticket to file: what the tracker is asked to create (its body before hostText), then its number and its rating (undefined: none) recorded under `key`, and the job saved. */
export interface SplitFiling {
  readonly kind: 'file';
  readonly create: { readonly title: string; readonly labels: readonly string[]; readonly body: string; readonly parent: TicketId };
  readonly key: string;
  readonly rated: TicketRating | undefined;
}

/**
 * Decides one ticket of a tracker split, in dependency order: a ticket already filed (filedChild) is skipped, so a
 * retry never files one twice; otherwise it is filed under the job's ticket, its body naming that ticket and the
 * tickets it depends on as `children` holds them now. `issue` is the split job's ticket (decideSplit's).
 */
export function decideSplitTicket(input: { readonly issue: TicketId; readonly ticket: SplitTicket; readonly children: Readonly<Record<string, unknown>>; readonly cfg: Config }): { readonly kind: 'filed' } | SplitFiling {
  const { ticket: t, children, issue: parent } = input;
  if (filedChild(children, t.key) !== null) return { kind: 'filed' };
  const deps = t.dependsOn.map((d) => ticketRef(issueOf(children, d)));
  const body = `${t.body.trim()}\n\n---\nPart of ${ticketRef(parent)}.${deps.length ? `\nDepends on ${deps.join(', ')}` : ''}`;
  return { kind: 'file', create: { title: t.title, labels: [input.cfg.label], body, parent }, key: t.name, rated: t.rated };
}

/** A finished tracker split, applied in this order: the comment, the job's label removed, the move to split with `note`, the worktree cleaned up, the report. */
export interface SplitFiled {
  readonly comment: string;
  readonly removeLabel: LabelRemoval;
  readonly note: string;
  readonly message: string;
}

/** Decides how a tracker split ends once every ticket (`order`, the keys in dependency order) is filed: the job's ticket (`issue`) names them and stays open to track them. */
export function decideSplitFiled(input: { readonly issue: TicketId; readonly order: readonly unknown[]; readonly children: Readonly<Record<string, unknown>>; readonly cfg: Config }): SplitFiled {
  const { order, children } = input;
  return {
    comment: `too big for one job, so it was split into ${order.map((k) => ticketRef(issueOf(children, k))).join(', ')}. They are built in dependency order; this ticket stays open to track them.`,
    removeLabel: { issue: input.issue, label: input.cfg.label },
    note: `split into ${order.length} tickets`,
    message: `Split into ${order.length} tickets.`,
  };
}
