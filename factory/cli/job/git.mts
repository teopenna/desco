// Part of the job program (factory/cli/job.mts): git facts about the checkout and a job's branch and worktree (#582).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  ROOT,
  gitRaw,
  gitTry,
} from '../../lib/env.mts';
import { worktreeOf } from './jobs.mts';
import type { Job } from '../../lib/core/types.mts';
import type { JobRecord } from './jobs.mts';

// ---------------------------------------------------------------- shared job state (E6.2)

/** Runs git with `input` on stdin; returns trimmed stdout, or throws with git's message. */
export function gitIn(args: readonly string[], input: string): string {
  return execFileSync('git', args, { cwd: ROOT, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
}

export function hasOrigin() { return gitTry(['remote', 'get-url', 'origin']).ok; }

export function changedFiles(job: JobRecord): string[] {
  const r = gitTry(['diff', '--name-only', `${job.baseRef}...HEAD`], worktreeOf(job));
  return r.ok ? r.out.split(/\r?\n/).filter(Boolean) : [];
}

/**
 * Every path the job's pinned head changes against the base, both sides of a rename, read in the main checkout so a
 * missing or broken worktree cannot hide a change. null when it cannot be read: approval then fails closed.
 */
export function touchedPaths(job: Job): string[] | null {
  if (!job.baseRef || !job.lastGate?.head) return null;
  const r = gitRaw(['diff', '--name-only', '-z', '--no-renames', '--no-relative', '--no-color', '--no-ext-diff', `${job.baseRef}...${job.lastGate.head}`]);
  return r.ok ? r.out.split('\0').filter(Boolean) : null;
}

export function cleanupWorktree(job: JobRecord): void {
  if (job.worktree && existsSync(job.worktree)) gitTry(['worktree', 'remove', '--force', job.worktree]);
  gitTry(['worktree', 'prune']);
  gitTry(['branch', '-D', job.branch]);
}

export const short = (sha: unknown): string => String(sha).slice(0, 7);

/** git merge-base --is-ancestor: exit 0 true, 1 false, anything else null. */
export function isAncestor(a: string, b: string): boolean | null {
  const r = gitTry(['merge-base', '--is-ancestor', a, b]);
  return r.code === 0 ? true : r.code === 1 ? false : null;
}
