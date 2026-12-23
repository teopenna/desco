// Part of the job program (factory/cli/job.mts): the gate's base merge and its conflicts, and a gate failure (#582).
// What each step decides is a pure function in factory/lib/core/commands/gate-base.mts (#588); the functions here read
// git and the worktree, run the bench, and apply each decision in the order it gives.
import { join } from 'node:path';
import {
  BENCH_COMMAND,
  BENCH_OUTPUTS,
  benchFailure,
  completeRegeneration,
  decideBaseContained,
  decideGateBaseConflict,
  decideGateFailed,
  gateConflictRecord,
} from '../../lib/core.mts';
import {
  git,
  gitRaw,
  gitTry,
  runNodeScript,
  writeJobFile,
} from '../../lib/env.mts';
import { regularFileBytes, writeTextFile } from '../../lib/job-files.mts';
import { tail } from '../../lib/checks.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg } from './session.mts';
import { worktreeOf } from './jobs.mts';
import { hasOrigin } from './git.mts';
import { blockJob, recordSloppy, transition } from './transition.mts';
import { report } from './briefs.mts';
import type { ConflictClassification, FileRecord } from '../../lib/core/gate/index.mts';
import type { ConflictFact } from '../../lib/core/commands/index.mts';
import type { JobRecord } from './jobs.mts';

/** What the gate needs to know about the base before its checks. An odd git error throws, and the job stays in gate. */
export function gateBaseFacts(job: JobRecord) {
  const wt = worktreeOf(job);
  // Only a checkout with an origin can fetch the base.
  if (hasOrigin()) gitTry(['fetch', 'origin', job.base]);
  const target = git(['rev-parse', '--verify', `${job.baseRef}^{commit}`], wt);
  const contained = decideBaseContained(gitTry(['merge-base', '--is-ancestor', target, 'HEAD'], wt));
  if (contained.kind === 'throw') throw new Error(contained.message);
  const dirty = Boolean(git(['status', '--porcelain'], wt));
  const ahead = Number(gitTry(['rev-list', '--count', `${job.baseRef}..HEAD`], wt).out || 0);
  return { target, facts: { baseInHead: contained.baseInHead, dirty, ahead, merge: null } };
}

/** One more gate failure: back to the builder, or to a human when it repeats the last one or the brake is reached. */
export function gateFailed(job: JobRecord, file: string, note = '', facts: unknown = {}) {
  const d = decideGateFailed(job, { file, note, facts, cfg });
  Object.assign(job, d.changes);
  if (d.kind === 'stall') {
    recordSloppy(job, d.sloppy);
    blockJob(job, d.reason);
    return report(job, d.message);
  }
  if (d.kind === 'cap') {
    blockJob(job, d.reason);
    return report(job, d.message);
  }
  transition(job, 'build', d.note);
  report(job, d.message);
}

const READABLE_MODES = ['100644', '100755'];

/** A worktree file's text: null unless it is a regular file (a symlink is never followed) of valid UTF-8. Never throws. */
function readWorktreeText(wt: string, path: string): string | null {
  const bytes = regularFileBytes(join(wt, path));
  if (bytes === null) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null; // not UTF-8: the caller refuses the file
  }
}

/**
 * The conflict facts classifyBaseConflict reads, one per conflicted path in git's order: its stages' modes, and its
 * text only when both sides are regular files on disk (a symlink's target is never opened). Never throws.
 */
export function gateConflictFacts(wt: string): ConflictFact[] {
  const listed = gitRaw(['ls-files', '-u', '-z'], wt);
  if (!listed.ok) return [];
  const stages = new Map<string, Record<string, string>>();
  for (const record of listed.out.split('\0').filter(Boolean)) {
    const m = /^(\d{6}) ([0-9a-f]{40,64}) ([1-3])\t(.+)$/.exec(record);
    if (!m) return [];
    const [, mode = '', , stage = '', path = ''] = m;
    let held = stages.get(path);
    if (!held) { held = {}; stages.set(path, held); }
    held[stage] = mode;
  }
  return [...stages].map(([path, s]) => ({ path, stages: s, text: READABLE_MODES.includes(String(s['2'])) && READABLE_MODES.includes(String(s['3'])) ? readWorktreeText(wt, path) : null }));
}

/** Which of `paths` the in-progress merge's index holds at stage 0, merged cleanly. [] on any git failure. */
export function stageZeroPaths(wt: string, paths: readonly string[]): string[] {
  const listed = gitRaw(['--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...paths], wt);
  if (!listed.ok) return [];
  return listed.out.split('\0').flatMap((record) => /^\d{6} [0-9a-f]{40,64} 0\t(.+)$/s.exec(record)?.[1] ?? []);
}

/**
 * Regenerates the bench on the merged tree for a resolution that needs it: writes the resolved import lists, takes
 * the base's side of each conflicted bench file (the bench parses scorecard.json before anything else), runs
 * BENCH_COMMAND once, and completes the resolution from what it wrote (completeRegeneration).
 * Returns { ok: true, writes, stage, files } or { ok: false, why }; never throws, and never cleans up.
 */
export function regenerateBench(job: JobRecord, resolution: ConflictClassification): { ok: true; headline: string; writes: { path: string; text: string }[]; stage: string[]; files: FileRecord[] } | { ok: false; why: string } {
  const wt = worktreeOf(job);
  const fails = (why: string): { ok: false; why: string } => ({ ok: false, why });
  try {
    for (const f of resolution.files) if (f.how === 'text') writeTextFile(join(wt, f.path), f.text);
  } catch {
    return fails('writing the resolved files failed');
  }
  const scorecards = resolution.files.filter((f) => f.kind === 'bench-scorecard').map((f) => f.path);
  if (scorecards.length && !gitTry(['--literal-pathspecs', 'checkout', '--theirs', '--', ...scorecards], wt).ok) return fails('taking the base side of the bench files failed');
  try {
    runNodeScript(BENCH_COMMAND.script, wt, BENCH_COMMAND.timeoutMs);
  } catch (e) {
    return fails(benchFailure(e));
  }
  // What the bench changed: the worktree against the index (unmerged paths included), and new untracked files.
  const [diffed, untracked] = [['diff', '--name-only', '-z'], ['ls-files', '--others', '--exclude-standard', '-z']].map((args) => gitRaw(args, wt))
    .map((r) => (r.ok ? r.out.split('\0').filter(Boolean) : null));
  const done = completeRegeneration(resolution, {
    scorecard: readWorktreeText(wt, 'bench/SCORECARD.md'),
    readme: readWorktreeText(wt, 'README.md'),
    outputs: BENCH_OUTPUTS.filter((p) => readWorktreeText(wt, p) !== null),
    changed: diffed && untracked && [...new Set([...diffed, ...untracked])],
  });
  return done.ok ? done : fails(done.reason);
}

/**
 * Before a failed regeneration's merge is aborted: puts back, from the index, the files the gate may have rewritten
 * that git had merged cleanly, which `git merge --abort` would otherwise refuse or leave dirty. Never throws.
 */
export function restoreGateWrites(wt: string): void {
  const clean = stageZeroPaths(wt, [...BENCH_OUTPUTS, 'README.md']);
  if (clean.length) gitTry(['--literal-pathspecs', 'checkout', '--', ...clean], wt);
}

/**
 * Writes the resolution of an in-progress merge of `target` (`writes`), stages `stage` and commits the merge with
 * `message`. Returns { ok: true }, or { ok: false, why } for the gate file; never throws, and never cleans up.
 */
export function resolveGateConflict(job: JobRecord, target: string, { writes, stage }: { writes: readonly { path: string; text: string }[]; stage: readonly string[] }, message: string): { ok: true } | { ok: false; why: string } {
  const wt = worktreeOf(job);
  const fails = (why: string): { ok: false; why: string } => ({ ok: false, why });
  try {
    try {
      for (const w of writes) writeTextFile(join(wt, w.path), w.text);
    } catch {
      return fails('writing the resolved files failed');
    }
    // Without --literal-pathspecs, a path holding * ? [ or starting with :( could stage other files.
    if (!gitTry(['--literal-pathspecs', 'add', '--', ...stage], wt).ok) return fails('git add failed');
    if (gitTry(['diff', '--name-only', '--diff-filter=U'], wt).out) return fails('the merge still has unresolved paths');
    if (gitTry(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], wt).out !== target) return fails('the merge being resolved is not the base the gate merged');
    if (!gitTry(['commit', '-q', '-m', message], wt).ok) return fails('git commit failed');
    if (gitTry(['rev-parse', 'HEAD^2'], wt).out !== target) return fails('the commit is not a merge of the base');
    return { ok: true };
  } catch (e) {
    return fails(`resolving it failed (${dig(e, 'code') || 'error'})`);
  }
}

/**
 * The base conflicts with the branch: undo the merge and send it back. Nobody erred, so no mistake is recorded.
 * `paths` are the conflicted paths read before any resolving; `tried` says why the gate did not resolve them itself.
 */
export function gateBaseConflict(job: JobRecord, file: string, target: string, m: { out: string; err: string }, { paths, tried }: { paths?: readonly string[] | null; tried?: string | null } = {}): void {
  const wt = worktreeOf(job);
  // git is asked for the conflicted paths only when none were read before the resolving.
  const conflicted = Array.isArray(paths) && paths.length ? paths : gitTry(['diff', '--name-only', '--diff-filter=U', '-z'], wt).out.split('\0').filter(Boolean);
  gitTry(['merge', '--abort'], wt); // fails harmlessly when git refused to start the merge
  const left = git(['status', '--porcelain'], wt);
  const d = decideGateBaseConflict(job, { file, target, conflicted, left, tried: tried ?? null, outputTail: tail(`${m.out}\n${m.err}`.trim()) });
  if (d.kind === 'block') {
    // Never reset someone's worktree: a person decides what to keep.
    blockJob(job, d.reason);
    return report(job, d.message);
  }
  writeJobFile(job, d.file.name, d.file.content);
  job.lastGate = gateConflictRecord(job, target, git(['rev-parse', 'HEAD'], wt));
  return gateFailed(job, file, d.note, d.facts);
}
