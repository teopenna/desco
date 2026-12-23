// Part of the job program (factory/cli/job.mts): team claims on tickets (E6.1) (#582).
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_CLAIM_HOURS,
  claimHolder,
  claimLine,
  isInstanceName,
  releaseLine,
  ticketRef,
} from '../../lib/core.mts';
import { ROOT } from '../../lib/env.mts';
import { attempt } from '../../lib/hosts.mts';
import { dig, isWhole } from '../../lib/core/values.mts';
import { cfg, fail, tracker } from './session.mts';
import { hostText } from './host-text.mts';
import type { JobClaim } from '../../lib/core/types.mts';
import type { TicketId } from '../../lib/core/tickets.mts';

// ---------------------------------------------------------------- team claims (E6.1)

/** `{ by: <worker> }` when a coordinator's worker runs this command (FACTORY_WORKER, E6.6), so the record names it. */
export function byWorker() {
  const w = process.env.FACTORY_WORKER;
  return isInstanceName(w) ? { by: w } : {};
}

/** This factory's instance name: FACTORY_INSTANCE, or one made once and kept in .factory/instance. */
export function instanceName() {
  const named = process.env.FACTORY_INSTANCE;
  if (named !== undefined) {
    if (!isInstanceName(named)) fail('FACTORY_INSTANCE must be 1 to 64 letters, digits, ".", "_" or "-".');
    return named;
  }
  const file = join(ROOT, '.factory', 'instance');
  const kept = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (isInstanceName(kept)) return kept;
  const made = `factory-${randomBytes(4).toString('hex')}`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${made}\n`);
  return made;
}

/**
 * With team.claim on, claims the ticket for this instance before a job starts (E6.1): refuses when another instance
 * holds it, posts this instance's claim, reads the comments back and keeps the ticket only when that claim is the
 * earliest live one, releasing it otherwise, so two instances racing for one ticket never both build it. Returns
 * `{ instance, nonce }`, or null with team.claim off or no tracker.
 */
export function takeClaim(issue: TicketId): JobClaim | null {
  // Under a coordinator's lease (FACTORY_LEASE, set by worker.mjs) the coordinator owns the ticket: no tracker claim.
  if (!dig(cfg, 'team', 'claim') || !tracker.enabled || process.env.FACTORY_LEASE) return null;
  const opts = () => ({ now: Date.now(), claimHours: claimHours() });
  const read = () => {
    const r = attempt(() => tracker.comments(issue));
    if (!r.ok) fail(`Could not read ticket ${ticketRef(issue)}'s comments to claim it: ${r.err}`);
    return r.value;
  };
  const me = instanceName();
  const before = claimHolder(read(), opts());
  if (before && before.instance !== me) fail(`Ticket ${ticketRef(issue)} is claimed by the factory instance ${before.instance}${before.at ? ` since ${before.at}` : ''}. Run queue again.`);
  // A claim of this instance's own that was never released (its run stopped): release it, so the new one can win.
  if (before) releaseClaim(issue, before);
  const nonce = randomBytes(6).toString('hex');
  tracker.comment(issue, hostText(null, `**Factory** instance \`${me}\` takes this ticket.\n\n${claimLine(me, nonce)}`));
  const holder = claimHolder(read(), opts());
  if (holder?.nonce === nonce) return { instance: me, nonce };
  releaseClaim(issue, { instance: me, nonce });
  return fail(`Ticket ${ticketRef(issue)} was claimed by the factory instance ${holder?.instance ?? 'another instance'} first. Run queue again.`);
}

/** team.claimHours, as teamConfigProblems has checked it, or its default. */
export function claimHours(): number {
  const hours = dig(cfg, 'team', 'claimHours');
  return isWhole(hours) ? hours : DEFAULT_CLAIM_HOURS;
}

/** Posts the release of a claim; a failure is not thrown, and the claim goes stale after team.claimHours. */
export function releaseClaim(issue: TicketId, claim: JobClaim): void {
  attempt(() => tracker.comment(issue, hostText(null, `**Factory** instance \`${claim.instance}\` releases this ticket.\n\n${releaseLine(claim.instance, claim.nonce)}`)));
}
