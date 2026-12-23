// Part of the job program (factory/cli/job.mts): the gate's review panel and the facts it reads (#582). What each step
// decides is a pure function in factory/lib/core/commands/gate-route.mts (#588); the functions here read git and the
// job folder, and apply each decision in the order it gives.
import {
  appendSection,
  decidePanelRecord,
  decidePanelStart,
  decideReworkStart,
  mergeTreeConflicts,
  panelResolutionHead,
} from '../../lib/core.mts';
import {
  gitRaw,
  gitTry,
  writeJobFile,
} from '../../lib/env.mts';
import { readJobFile } from '../../lib/job-files.mts';
import { cfg } from './session.mts';
import { worktreeOf } from './jobs.mts';
import { isAncestor } from './git.mts';
import type { JobRecord } from './jobs.mts';

/**
 * What the builder changed in a reopened round: the diff from the reviewed head merged with `target` (conflict
 * markers left in) to HEAD. Read untrimmed, so leading blank lines keep their line numbers. Null on any git failure.
 * A conflicted path whose text cannot be read is left out of `texts`, which brings back the full panel.
 */
function resolutionFacts(job: JobRecord, reviewed: string, target: string) {
  const run = (args: string[], codes: (number | null)[] = [0]): string => {
    const r = gitRaw(args, worktreeOf(job));
    if (!codes.includes(r.code)) throw new Error(r.err);
    return r.out;
  };
  try {
    run(['merge-base', '--is-ancestor', reviewed, 'HEAD']);
    const { tree, conflicted, wholeFile } = mergeTreeConflicts(run(['merge-tree', '--write-tree', '--name-only', '-z', reviewed, target], [0, 1]));
    const diff = ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-renames'];
    const texts: Record<string, string> = Object.create(null);
    for (const path of conflicted) {
      const blob = gitRaw(['cat-file', 'blob', `${tree}:${path}`], worktreeOf(job));
      if (blob.ok) texts[path] = blob.out;
    }
    return {
      conflicted,
      files: run([...diff, '--name-only', '-z', tree, 'HEAD']).split('\0').filter(Boolean),
      diff: run([...diff, '-U0', '--src-prefix=a/', '--dst-prefix=b/', '--diff-algorithm=myers', tree, 'HEAD']),
      texts,
      wholeFile,
    };
  } catch {
    return null;
  }
}

/**
 * The facts decideReworkScope reads for round job.round: the last round's verdicts, the gated commit, and, when that
 * round failed at a readable commit, the failed reviewers' review files, the tree at the failed commit, the paths the
 * branch's own first-parent, non-merge commits changed since then (both rename sides) and their ancestry. Never throws.
 */
export function reworkScopeFacts(job: JobRecord) {
  const { previous, head, probe } = decideReworkStart(job);
  if (!probe) return { previous, head };
  const { failed, commit } = probe;
  const read = (name: string): string | null => { try { return readJobFile(job.id, `review-${job.round - 1}-${name}.md`); } catch { return null; } };
  const paths = (args: string[]): string[] | null => { const r = gitRaw(args); return r.ok ? r.out.split('\0').filter(Boolean) : null; };
  return {
    previous,
    head,
    texts: Object.fromEntries(failed.map((name) => [name, read(name)])),
    files: paths(['ls-tree', '-r', '-z', '--full-tree', '--name-only', commit]),
    changed: paths(['log', '--no-color', '--no-show-signature', '--first-parent', '--no-merges', '--no-renames', '--name-only', '-z', '--format=', `${commit}..${probe.head}`]),
    ancestor: isAncestor(commit, probe.head),
  };
}

/** Decides who reviews this round and what each reads, records both, and says so at the end of the gate file the approver reads. */
export function recordPanel(job: JobRecord, file: string, target: string): void {
  const reviewed = panelResolutionHead(job);
  // The resolution is read only for a round reopened with a reviewed head.
  const resolution = reviewed === null ? null : resolutionFacts(job, reviewed, target);
  const start = decidePanelStart(job, { resolution, cfg });
  // Each reviewed commit is asked once: its merges since, then its ancestry.
  const probes = start.commits.map((commit) => {
    const m = gitTry(['rev-list', '--merges', '--count', `${commit}..${start.gated}`]);
    return { commit, merges: m.ok && /^\d+$/.test(m.out) ? Number(m.out) : null, ancestor: isAncestor(commit, String(start.gated)) };
  });
  const d = decidePanelRecord(job, start, probes);
  job.panels = d.panels;
  writeJobFile(job, file, appendSection(readJobFile(job.id, file), d.section));
}
