// Part of the job program (factory/cli/job.mts): the spec stages: the design-done, spec-done and acceptance-done commands (#582).
// What each decides is a set of pure functions in factory/lib/core/commands/spec.mts (#588); a command here loads the
// job, gathers the facts each phase needs, and applies each decision in the order it gives.
import { join } from 'node:path';
import {
  acceptanceFolder,
  callerSourcePaths,
  decideAcceptanceDone,
  decideAcceptanceDoneStart,
  decideAcceptanceRecord,
  decideDesignDone,
  decideSpecAccepted,
  decideSpecDoneChecks,
  decideSpecDoneFollowUp,
  decideSpecDoneRead,
  decideSpecDoneStart,
  decideToBuild,
  knownGapsPath,
  specProbesFile,
} from '../../lib/core.mts';
import {
  errorCode,
  gitRaw,
  gitTry,
  jobDir,
  worktreeSources,
  writeJobFile,
} from '../../lib/env.mts';
import {
  jobFileExists,
  jobFilePath,
  jobFileSize,
  pathExists,
  readDirEntries,
  readFileBytes,
  readJobFile,
  readTextFile,
  regularFileText,
  removeJobFile,
} from '../../lib/job-files.mts';
import { cfg, fail } from './session.mts';
import { loadJob, worktreeOf } from './jobs.mts';
import { blockJob, recordSloppy, refuseSloppy, stageRefusal, transition } from './transition.mts';
import { ACCEPTANCE_DIR, sha256 } from './test-checks.mts';
import { report } from './briefs.mts';
import type { AcceptanceEntry, ContextOutcome, ContextStep, SpecCheckRow } from '../../lib/core/commands/index.mts';
import type { Args } from './args.mts';
import type { JobRecord } from './jobs.mts';

export const designDoneCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  const decision = decideDesignDone({ stageRefusal: stageRefusal(job, 'design'), exists: jobFileSize(job.id, 'design.md') !== null, dir: jobDir(job.id) });
  if (decision.kind === 'refuse') fail(decision.message);
  transition(job, decision.to);
  report(job, decision.message);
};

export const specDoneCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  const start = decideSpecDoneStart({ stageRefusal: stageRefusal(job, 'spec'), exists: jobFileExists(job.id, 'spec.md'), dir: jobDir(job.id) });
  if (start.kind === 'refuse') fail(start.message);
  if (start.kind === 'refuse-sloppy') refuseSloppy(job, start.found, start.message);
  const spec = readJobFile(job.id, start.file);
  const gather = decideSpecDoneRead(spec);
  if (gather.kind === 'refuse-sloppy') refuseSloppy(job, gather.found, gather.message);
  // One read of the worktree, shared by the Boundary probes check and the context pack; then the other facts, in the order the checks read them.
  const read = worktreeSources(job.worktree, (files) => callerSourcePaths(files, cfg));
  const knownGaps = knownGapsText(job);
  const definedFixtures = gather.fixtures.filter((name) => definedInWorktree(job, name));
  const baseCore = baseCoreText(job);
  const testFiles = namedTestFiles(job, gather.testPaths);
  const checked = decideSpecDoneChecks(job, { spec, files: read.files, sources: read.sources, knownGaps, definedFixtures, baseCore, testFiles, cfg });
  if (checked.kind === 'refuse-probes') {
    writeJobFile(job, checked.probes.name, checked.probes.content);
    refuseSloppy(job, checked.found, checked.message);
  }
  job.estimate = checked.estimate;
  if (checked.overBudget) recordSloppy(job, checked.overBudget);
  const then = decideSpecDoneFollowUp({ route: checked.route, sizeLine: checked.sizeLine, context: writeContextPack(job, checked.context) });
  if (then.kind === 'grill') {
    transition(job, then.to);
    return report(job, then.message);
  }
  specAccepted(job, then.headline, then.sizeLine);
};

/**
 * The text of factory/lib/core.mts at the job's base, or null where the base has no such file (another project). A
 * base from before #559 has it as factory/lib/core.mjs, so a job started then still reads its base's names.
 */
function baseCoreText(job: JobRecord): string | null {
  if (!job.baseRef) return null;
  for (const path of ['factory/lib/core.mts', 'factory/lib/core.mjs']) {
    const shown = gitRaw(['show', `${job.baseRef}:${path}`]);
    if (shown.ok) return shown.out;
  }
  return null;
}

/** Whether the job's worktree already names `name` as a whole word under test/ or factory/: a fixture defined in code. */
function definedInWorktree(job: JobRecord, name: string): boolean {
  return job.worktree ? gitTry(['grep', '-q', '-w', '-F', '-e', name, '--', 'test', 'factory'], job.worktree).ok : false;
}

/** The test files of `paths` that exist in the job's worktree, as [{ path, text }]; one that cannot be read is skipped. */
function namedTestFiles(job: JobRecord, paths: readonly string[]): { path: string; text: string }[] {
  const wt = job.worktree;
  if (!wt) return [];
  return paths.flatMap((path) => {
    const read = readTextFile(join(wt, path));
    return read.ok ? [{ path, text: read.text }] : [];
  });
}

/**
 * Writes context.md, the context pack, or removes a stale one when none is built or the write fails. Never throws:
 * returns what became of it, for spec-done's report.
 */
function writeContextPack(job: JobRecord, step: ContextStep): ContextOutcome {
  const remove = () => { try { removeJobFile(job.id, 'context.md'); } catch { /* none to remove, or cannot */ } };
  if (step.kind === 'remove') {
    remove();
    return { kind: 'not-built', note: step.note };
  }
  try {
    writeJobFile(job, step.file.name, step.file.content);
    return { kind: 'written' };
  } catch (e) {
    remove();
    return { kind: 'write-failed', code: errorCode(e) };
  }
}

/**
 * The tracked JavaScript and TypeScript sources of the job's worktree that the Plan caller rule reads, as
 * `[{ path, text }]`; `[]` without a worktree. A path that is not a regular file, or cannot be read, is skipped.
 */
export function callerSources(job: JobRecord) {
  return worktreeSources(job.worktree, (files) => callerSourcePaths(files, cfg)).sources;
}

/** probes-<specRound>.md: one block per check that stops the spec (Boundary probes, I/O trace, Self-check, Tests that change, Never throws, Docs that change, Decision tables, Known gaps, Root cause). Returns the file name. */
export function writeProbes(job: JobRecord, checks: readonly SpecCheckRow[]): string {
  const file = specProbesFile(job, checks);
  writeJobFile(job, file.name, file.content);
  return file.name;
}

/** The text of the probes.knownGaps document in the job's worktree, or null: no usable path, no such regular file, or a read that fails. */
function knownGapsText(job: JobRecord): string | null {
  const path = knownGapsPath(cfg);
  if (path === null) return null;
  try {
    return regularFileText(join(worktreeOf(job), path));
  } catch {
    return null;
  }
}

/** Moves an accepted spec on to build, or to a plan review. `sizeLine`, when a non-empty string, is printed on its own line after the headline. */
export function specAccepted(job: JobRecord, headline: string, sizeLine?: string): void {
  const decision = decideSpecAccepted(job, { headline, sizeLine, cfg });
  if (decision.kind === 'plan-review') {
    blockJob(job, decision.reason, decision.waitingFor);
    return report(job, decision.message);
  }
  toBuild(job);
  report(job, decision.message);
}

/** The step after an accepted, approved spec: the acceptance tests stage when the plan has it (#488), else the build. */
export function toBuild(job: JobRecord, note?: string): void {
  transition(job, decideToBuild(job), note);
}

/** What is under `<job dir>/acceptance/` that is not a folder, in walk order; a folder that is missing gives none. */
function acceptanceEntries(job: JobRecord): AcceptanceEntry[] {
  const entries: AcceptanceEntry[] = [];
  const walk = (dir: string, rel: string): void => {
    const listed = readDirEntries(dir);
    if (listed === null) return;
    for (const e of listed) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), path);
      else entries.push({ path, kind: e.isFile() ? 'file' : 'other' });
    }
  };
  walk(jobFilePath(job.id, ACCEPTANCE_DIR), '');
  return entries;
}

// The acceptance agent wrote its tests (#488): checks them and records each one's hash, which the gate compares
// before it runs them, then moves the job on to the build.
export const acceptanceDoneCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  const start = decideAcceptanceDoneStart({ stageRefusal: stageRefusal(job, 'acceptance') });
  if (start.kind === 'refuse') fail(start.message);
  const { files, problems } = acceptanceFolder(acceptanceEntries(job));
  const wt = job.worktree;
  // Asked only with a worktree: without one no file can be taken.
  const taken = wt ? files.filter((f) => pathExists(join(wt, f))) : [];
  const decision = decideAcceptanceDone({ files, problems, taken, dir: jobFilePath(job.id, ACCEPTANCE_DIR), cfg });
  if (decision.kind === 'refuse') fail(decision.message);
  const hashes = Object.fromEntries(decision.files.map((f) => [f, sha256(readFileBytes(join(jobFilePath(job.id, ACCEPTANCE_DIR), f)))]));
  const record = decideAcceptanceRecord(job, { files: decision.files, hashes });
  job.acceptance = record.acceptance;
  transition(job, record.to, record.note);
  report(job, record.message);
};
