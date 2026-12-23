// Part of the job program (factory/cli/job.mts): job records on the records branch (E1.1), and the pull request and its body (#582).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  RECORDS_DEFAULTS,
  RECORD_STAGES,
  buildRecord,
  closingLine,
  finishPrDescription,
  formatDuration,
  isRecordFile,
  pullTitle,
  recordLink,
  renderEvidenceSummary,
  scanSecrets,
  skippedCheckRows,
} from '../../lib/core.mts';
import {
  gitTry,
  jobDir,
  saveJob,
} from '../../lib/env.mts';
import { dig } from '../../lib/core/values.mts';
import { SELF, cfg, codeHost, isTerminal, tracker } from './session.mts';
import { listOf, worktreeOf } from './jobs.mts';
import { gitIn, hasOrigin } from './git.mts';
import { comment, firstLine, hostText, tellTicket } from './host-text.mts';
import type { OpenedPull } from '../../lib/hosts.mts';
import type { Job, LastGate } from '../../lib/core/types.mts';
import type { RecordFile } from '../../lib/core/records.mts';
import type { JobRecord } from './jobs.mts';

// ---------------------------------------------------------------- job records (E1.1)

export const RECORDS = recordsSettings(dig(cfg, 'records'));

/** `records` in the config as recordsConfigProblems has checked it (a wrong one stopped the script above), over its defaults. */
function recordsSettings(set: unknown): { enabled: boolean; branch: string } {
  const enabled = dig(set, 'enabled');
  const branch = dig(set, 'branch');
  return { enabled: typeof enabled === 'boolean' ? enabled : RECORDS_DEFAULTS.enabled, branch: typeof branch === 'string' ? branch : RECORDS_DEFAULTS.branch };
}

/** What storeRecord gives. */
interface StoredRecord {
  ok: boolean;
  commit: string | null;
  changed: boolean;
  pushed: boolean;
  err: string;
}

/**
 * Puts `files` ([{ name, text }]) at jobs/<id>/ on the records branch, replacing that folder and keeping every other
 * job's, with git plumbing in this checkout's object store (no checkout, no index). With `push`, builds on origin's tip
 * and pushes without force, rebuilding on a lost race up to three times. A tree equal to the tip's writes no commit.
 * Never throws: returns { ok, commit, changed, pushed, err }.
 */
function storeRecord(id: string, files: readonly RecordFile[], push: boolean): StoredRecord {
  const ref = `refs/heads/${RECORDS.branch}`;
  let err = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (push) gitTry(['fetch', '-q', 'origin', `+${ref}:refs/remotes/origin/${RECORDS.branch}`]);
      const remoteTip = push ? gitTry(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${RECORDS.branch}^{commit}`]) : { ok: false, code: null, out: '', err: '' };
      const localTip = gitTry(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      const base = remoteTip.ok ? remoteTip.out : localTip.ok ? localTip.out : null;
      const blob = (text: string): string => gitIn(['hash-object', '-w', '--stdin'], text);
      const tree = (entries: readonly string[]): string => gitIn(['mktree'], entries.length ? `${entries.join('\n')}\n` : '');
      const listed = (spec: string): string[] => { const r = gitTry(['ls-tree', spec]); return r.ok ? r.out.split('\n').filter(Boolean) : []; };
      const named = (entry: string): string | undefined => entry.split('\t')[1];
      const jobTree = tree(files.map((f) => `100644 blob ${blob(f.text)}\t${f.name}`));
      const jobs = tree([...(base ? listed(`${base}:jobs`) : []).filter((e) => named(e) !== id), `040000 tree ${jobTree}\t${id}`]);
      const root = tree([...(base ? listed(base) : [`100644 blob ${blob('# Factory job records\n\nOne folder per job under jobs/, published when the job reaches a decision. Never merged into the code.\n')}\tREADME.md`]).filter((e) => named(e) !== 'jobs'), `040000 tree ${jobs}\tjobs`]);
      if (base && gitTry(['rev-parse', `${base}^{tree}`]).out === root) {
        if (!localTip.ok || localTip.out !== base) gitTry(['update-ref', ref, base]);
        return { ok: true, commit: base, changed: false, pushed: push, err: '' };
      }
      const commit = gitIn(['commit-tree', root, ...(base ? ['-p', base] : []), '-m', `Record of job ${id}`], '');
      gitIn(['update-ref', ref, commit], '');
      if (!push) return { ok: true, commit, changed: true, pushed: false, err: '' };
      const pushed = gitTry(['push', '-q', 'origin', `${commit}:${ref}`]);
      if (pushed.ok) return { ok: true, commit, changed: true, pushed: true, err: '' };
      err = pushed.err.split('\n')[0] ?? '';
    } catch (e) {
      return { ok: false, commit: null, changed: false, pushed: false, err: firstLine(e) };
    }
  }
  return { ok: false, commit: null, changed: false, pushed: false, err: err || 'the push lost three races' };
}

/**
 * Publishes the job's record (buildRecord, then storeRecord), saves `job.record`, and shows the record on the pull
 * request, or on the ticket of a finished job without one. Never throws and changes nothing else in the job; returns the
 * line for the command's output.
 */
export function publishRecord(job: JobRecord): string {
  const decision = job.history.findLast((h) => typeof h.stage === 'string' && RECORD_STAGES.includes(h.stage));
  const at = new Date().toISOString();
  const push = Boolean(job.issue && codeHost.enabled && hasOrigin());
  let line: string;
  try {
    const dir = jobDir(job.id);
    const files: Record<string, string> = {};
    for (const name of existsSync(dir) ? readdirSync(dir).filter(isRecordFile) : []) {
      try { files[name] = readFileSync(join(dir, name), 'utf8'); } catch { /* unreadable: left out of the record */ }
    }
    const hostType = dig(cfg, 'codeHost', 'type');
    const link = push ? recordLink(job, RECORDS.branch, typeof hostType === 'string' ? hostType : undefined) : null;
    const where = link ?? `the branch ${RECORDS.branch} of this repository, at jobs/${job.id}/ (git show ${RECORDS.branch}:jobs/${job.id}/index.md)`;
    const built = buildRecord(job, files, { blank: (t) => hostText(job, t), scan: scanSecrets, where });
    const stored = storeRecord(job.id, built.files, push);
    const error = stored.ok ? null : hostText(job, stored.err).slice(0, 500);
    job.record = { decisionAt: decision?.at ?? null, at, branch: RECORDS.branch, commit: stored.commit, pushed: stored.pushed, link: stored.pushed ? link : null, withheld: built.withheld, pending: !stored.ok, error };
    const kept = built.withheld.length ? ` ${built.withheld.length} file(s) withheld by the secrets scan: ${built.withheld.map((w) => w.name).join(', ')}.` : '';
    line = stored.ok ? `Record published: ${link ?? where}.${kept}` : `Record not published: ${error}. Retry with: ${SELF} record ${job.id}`;
  } catch (e) {
    job.record = { decisionAt: decision?.at ?? null, at, branch: RECORDS.branch, commit: null, pushed: false, link: null, withheld: [], pending: true, error: hostText(job, firstLine(e)).slice(0, 500) };
    line = `Record not published: ${job.record.error}. Retry with: ${SELF} record ${job.id}`;
  }
  saveJob(job);
  if (job.record.pushed) {
    try {
      if (job.pr) refreshPullBody(job);
      else if (isTerminal(job.stage)) comment(job, `the job record is at ${job.record.link}`);
    } catch (e) { line += ` The pull request or ticket was not updated: ${firstLine(e)}.`; }
  }
  return line;
}

export function prBody(job: JobRecord): string {
  const dir = jobDir(job.id);
  const read = (f: string): string => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8').trim() : '');
  const fewer = (p: unknown): string => {
    const count = listOf(dig(p, 'reviewers')).length;
    return dig(p, 'rule') === 'conflict-only' ? ` (conflict-only: ${count === 1 ? 'one reviewer' : `${count} reviewers`})` : '';
  };
  const rounds = Object.entries(job.verdicts).filter(([, v]) => Object.keys(v).length).map(([round, v]) => `- Round ${round}: ${Object.entries(v).map(([n, x]) => `${n} ${x.verdict}`).join(', ')}${fewer(dig(job.panels, round))}`);
  const spec = read('spec.md');
  const gate: LastGate = job.lastGate || { checks: [] };
  const sha = (s: string): string => s.slice(0, 7);
  const when = !gate.head || !gate.base ? 'These ran on this exact commit before any reviewer saw it.'
    : gate.rechecked ? `These ran on this exact commit (${sha(gate.head)}) after the factory merged ${job.baseRef} at ${sha(gate.base)} into the branch. The reviewers saw the branch before that merge, which brought in only the base's own commits.`
      : gate.merged ? `These ran on this exact commit (${sha(gate.head)}), after the factory merged ${job.baseRef} at ${sha(String(dig(gate.merged, 'base')))} into the branch, before any reviewer saw it.`
      : `These ran on this exact commit (${sha(gate.head)}, checked against ${job.baseRef} at ${sha(gate.base)}) before any reviewer saw it.`;
  const gateChecks = gate.checks ?? [];
  const ran = gateChecks.length
    ? gateChecks.map((c) => `| \`${c.cmd}\`${c.set === 'job' ? " (this job's config)" : ''} | ${c.pass ? 'passed' : 'FAILED'} | ${formatDuration(c.ms)} |`)
    : ['| (no checks configured) | - | - |'];
  ran.push(...skippedCheckRows(gate.skipped));
  let proof: { text: string } | null = null;
  try { proof = renderEvidenceSummary(JSON.parse(read(`evidence-${gate.round ?? job.round}.json`) || 'null')); } catch { /* an unreadable record leaves the section out */ }
  const fold = (title: string, body: string): string => (body ? `<details><summary>${title}</summary>\n\n${body.length > 20000 ? `${body.slice(0, 20000)}\n\n(truncated)` : body}\n\n</details>` : '');
  return [
    finishPrDescription(read('pr.md')),
    `### Checks the factory ran\n\n${when}\n\n| Check | Result | Time |\n|---|---|---|\n${ran.join('\n')}`,
    proof?.text ?? '',
    `### Reviews\n\n${rounds.join('\n') || 'Reviews have not run yet.'}`,
    RECORDS.enabled ? `### Job record\n\n${job.record?.link ? `Every stage file of this job: ${job.record.link}` : 'Published when the job reaches a decision.'}` : '',
    '---',
    job.issue ? closingLine(job.issue) : '',
    '> This pull request was written and reviewed by AI agents in the software factory. A human owns the decision to ship it.',
    `**Kind:** ${job.type} | **Risk:** ${job.risk} | **Touches:** ${listOf(job.surfaces).join(', ') || 'nothing flagged'} | **Review rounds:** ${job.round} | **Gate failures:** ${job.gateFailures}`,
    fold('Builder notes', read(`build-${job.round}.md`)),
    fold('Design', read('design.md')),
    fold('Spec', spec),
  ].filter(Boolean).join('\n\n');
}

/** Re-renders the open pull request's body from the job folder. */
function refreshPullBody(job: JobRecord): void {
  codeHost.updatePull(job.pr?.number, { body: hostText(job, prBody(job)) });
}

export function openPr(job: JobRecord): void {
  if (!job.issue || !codeHost.enabled || !hasOrigin()) return;
  const push = gitTry(['push', '-u', 'origin', job.branch], worktreeOf(job));
  if (!push.ok) throw Object.assign(new Error(`git push failed: ${push.err}`), { push: true, detail: push.err });
  // What was pushed, and when: a head pushed moments ago may have checks the host has not reported yet (decideHostMerge).
  const at = new Date().toISOString();
  const recordPush = (pr: NonNullable<Job['pr']>): void => { const head = gitTry(['rev-parse', '--verify', `${job.branch}^{commit}`]); pr.pushed = head.ok ? { head: head.out, at } : null; };
  if (job.pr) { recordPush(job.pr); refreshPullBody(job); return; }
  const pr = pullOf(codeHost.openPull({ head: job.branch, base: job.base, title: pullTitle(job.title, job.issue), body: hostText(job, prBody(job)) }));
  job.pr = pr;
  recordPush(pr);
  const issue = job.issue;
  tellTicket(job, 'link the pull request', () => tracker.linkPull(issue, { url: String(pr.url), number: pr.number, title: pullTitle(job.title, issue) }));
}

/** An opened pull request as job.pr keeps it: the host's url and number, each null when the host gave none of that type. */
function pullOf(opened: OpenedPull): NonNullable<Job['pr']> {
  return { url: typeof opened.url === 'string' ? opened.url : null, number: typeof opened.number === 'number' ? opened.number : null };
}
