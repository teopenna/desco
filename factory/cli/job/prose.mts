// Part of the job program (factory/cli/job.mts): the prose command: module prose for the atlas (#323) (#582). What it
// decides is a pure function in factory/lib/core/commands/context.mts (#588); the command gathers the facts and
// applies it.
import { join } from 'node:path';
import {
  decideProseListed,
  decideProseRemove,
  decideProseSet,
  decideProseStamp,
  decideProseStart,
  decideProseStore,
  decideProseTarget,
  proseWriteFailure,
} from '../../lib/core.mts';
import {
  PROSE_FILE,
  ROOT,
  errorCode,
  git,
  saveAtlasProse,
  withFileLock,
} from '../../lib/env.mts';
import { isFolder, isRegularFile, readFileBytes } from '../../lib/job-files.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg, fail, say } from './session.mts';
import { loadJob } from './jobs.mts';
import { proseStore } from './context-files.mts';
import type { ProseFileRead, ProseListing, StoreSave, Thrown } from '../../lib/core/commands/index.mts';
import type { ProseRecord } from '../../lib/core/context/index.mts';
import type { Args } from './args.mts';

/** The tracked files under `root` (`git ls-files -z`), or git's exit status and errorCode when it failed. */
function listTracked(root: string): ProseListing {
  try {
    return { ok: true, files: git(['ls-files', '-z'], root).split('\0').filter(Boolean) };
  } catch (e) {
    return { ok: false, status: dig(e, 'status'), code: errorCode(e) };
  }
}

/** The module's file at `path` under `root`, read for its stamp. */
function readModule(root: string, path: string): ProseFileRead {
  const file = join(root, path);
  if (!isRegularFile(file)) return { kind: 'not-file' };
  try { return { kind: 'bytes', bytes: readFileBytes(file) }; } catch (e) { return { kind: 'unreadable', code: errorCode(e) }; }
}

/**
 * Reads the prose store under its lock, applies change(modules), which decides the save, and saves it. Every stop is
 * thrown, never passed to fail, whose exit would skip the lock's release. Returns what to say after the lock.
 */
function changeProseStore(change: (modules: readonly ProseRecord[]) => StoreSave): string {
  return withFileLock(PROSE_FILE, 'prose', () => {
    const read = decideProseStore(proseStore());
    if (read.kind === 'throw') throw new Error(read.message);
    const save = change(read.modules);
    try { saveAtlasProse(save.text); } catch (e) { throw new Error(proseWriteFailure(errorCode(e))); }
    return save.message;
  });
}

/** Whether a decision is a stop. */
const isThrown = (decision: object): decision is Thrown => dig(decision, 'kind') === 'throw';

/** A decision that may stop: its value, or the stop thrown (the command runs it under the store's lock). */
function orThrow<T extends object>(decision: T | Thrown): T {
  if (isThrown(decision)) throw new Error(decision.message);
  return decision;
}

/** `prose`: module prose, a purpose line and conventions for one atlas module, stamped with its file's hash (#323). Touches no job state. */
export const proseCommand: (args: Args) => void = ({ _, flags, repeated = [] }) => {
  const start = decideProseStart({ words: _, flags, repeated });
  if (start.kind === 'refuse') fail(start.message);
  if (start.kind === 'remove') return say(changeProseStore((modules) => orThrow(decideProseRemove(modules, start.path))));
  const job = start.job === undefined ? null : loadJob(start.job);
  // Only a job's worktree path can be looked at; no job, or one without a path, needs no look.
  const worktreeIsFolder = job !== null && typeof job.worktree === 'string' && job.worktree !== '' && isFolder(job.worktree);
  const target = decideProseTarget(job, { worktreeIsFolder, mainRoot: ROOT });
  if (target.kind === 'refuse') fail(target.message);
  const message = changeProseStore((modules) => {
    const listed = orThrow(decideProseListed(start.path, listTracked(target.root), { where: target.where, cfg }));
    // The file is read only when it is one of the atlas modules, as the decision says.
    const stamp = listed.stamp ? orThrow(decideProseStamp(start.path, readModule(target.root, start.path))).sha256 : null;
    return orThrow(decideProseSet(modules, start, { sha256: stamp, modulePaths: listed.modulePaths, job: target.job, now: new Date().toISOString() }));
  });
  say(message);
};
