// Part of the job program (factory/cli/job.mts): the atlas, profile and notes files of a job, and the atlas, notes and prose stores they read (#582).
// The report lines and the stores' refusals are pure functions in factory/lib/core/commands/context.mts (#588).
import { join } from 'node:path';
import {
  BRIEF_ROLES,
  atlasHash,
  atlasLimit,
  atlasModulePaths,
  atlasProseUse,
  customGuidelinePath,
  decideNoteStore,
  jobAtlas,
  jobAtlasNote,
  jobFileLine,
  jobNotes,
  jobNotesNote,
  notesLimit,
  profileLimit,
  projectProfile,
  readAtlasProse,
  readNotes,
  refreshAtlas,
} from '../../lib/core.mts';
import {
  ROOT,
  errorCode,
  gitTry,
  readAtlas,
  readAtlasProseFile,
  readNotesFile,
  saveAtlas,
  trackedFileBytes,
  writeJobFile,
} from '../../lib/env.mts';
import { isRegularFile, jobFileSize, pathExists, removeJobFile } from '../../lib/job-files.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg } from './session.mts';
import { jobText } from './jobs.mts';
import type { JobFileRemoval, JobFileWritten, NotesFileRead } from '../../lib/core/commands/index.mts';
import type { JobAtlas, JobNotes, ProseRecord, ResearchNote } from '../../lib/core/context/index.mts';
import type { JobRecord } from './jobs.mts';

const ATLAS_MD = 'atlas.md';

/** Removes the job file `name` before it is written again: removed, or how it failed (a missing one is no failure to report). */
function removeEarlier(job: JobRecord, name: string): JobFileRemoval {
  try { removeJobFile(job.id, name); return { ok: true }; } catch (e) { return { ok: false, missing: dig(e, 'code') === 'ENOENT', code: errorCode(e) }; }
}

/** Writes the job file `name` when there is `text` to write: not tried, written, or how it failed. */
function writeWhenText(job: JobRecord, name: string, text: string | null): JobFileWritten {
  if (typeof text !== 'string') return { kind: 'none' };
  try { writeJobFile(job, name, text); return { kind: 'written' }; } catch (e) { return { kind: 'failed', code: errorCode(e) }; }
}

/** Whether the job folder holds atlas.md as a regular file (lstat: a link or a directory is not). */
export function hasAtlasFile(job: JobRecord) {
  return jobFileSize(job.id, ATLAS_MD) !== null;
}

/**
 * Writes atlas.md, the repo atlas checked against the job's worktree (jobAtlas), after removing any earlier one.
 * Nothing is read when atlas.maxBytes is 0, and the worktree is not read when there is no .factory/atlas.json. Never
 * throws: returns '' when it wrote atlas.md or there is nothing to write, else the report's line: the write or
 * jobAtlasNote sentence first, then the removal sentence, joined by one space, either alone when the other is empty.
 * It also reads factory/memory/atlas-prose.json when it reads the atlas; a store that cannot be read gives atlas.md
 * without prose and one more sentence in the line, after the others.
 */
export function writeAtlasFile(job: JobRecord): string {
  let result: JobAtlas | { text: null; reason: 'error' };
  let proseNote = '';
  try {
    const stored = atlasLimit(cfg) === 0 ? undefined : readAtlas();
    let current: { path: string; sha256: string | null }[] = [];
    let prose: ProseRecord[] | null = null;
    if (stored !== undefined) {
      ({ prose, note: proseNote } = atlasProseUse(proseStore()));
      if (!job.worktree) throw new Error('The job has no worktree.');
      current = trackedFileBytes(job.worktree, (files) => atlasModulePaths(files, cfg)).sources.map((s) => ({ path: s.path, sha256: atlasHash(s.bytes) }));
    }
    result = jobAtlas(stored, current, cfg, prose);
  } catch {
    result = { text: null, reason: 'error' };
  }
  const removal = removeEarlier(job, ATLAS_MD);
  return jobFileLine(ATLAS_MD, { note: jobAtlasNote(result), removal, write: writeWhenText(job, ATLAS_MD, result.text), after: proseNote });
}

/** The BRIEF_ROLES with a project guidelines file (#483), read from the job's worktree, or the main checkout before it has one. */
export function guidelineRoles(job: JobRecord) {
  const base = job.worktree && pathExists(job.worktree) ? job.worktree : ROOT;
  return BRIEF_ROLES.filter((role) => isRegularFile(join(base, customGuidelinePath(role))));
}

const PROFILE_MD = 'profile.md';

/** Whether the job folder holds profile.md as a regular file (lstat: a link or a directory is not). */
export function hasProfileFile(job: JobRecord) {
  return jobFileSize(job.id, PROFILE_MD) !== null;
}

/**
 * The tracked files at a commit as [{ path, bytes }], from one `git ls-tree -r -l`, or null when git cannot list them.
 * Submodules and links have no size and are left out.
 */
function filesAt(ref: string): { path: string; bytes: number }[] | null {
  const r = gitTry(['ls-tree', '-r', '-l', '-z', '--full-tree', ref]);
  if (!r.ok) return null;
  return r.out.split('\0').flatMap((row) => {
    const tab = row.indexOf('\t');
    const size = tab < 0 ? NaN : Number(row.slice(0, tab).trim().split(/\s+/)[3]);
    return Number.isSafeInteger(size) ? [{ path: row.slice(tab + 1), bytes: size }] : [];
  });
}

/**
 * Writes profile.md, the project profile (projectProfile), once per job: from the files tracked at the job's base and
 * the base's last 50 commit subjects. A job folder that already holds it, a job with no base yet, or profile.maxBytes 0
 * writes nothing. Never throws: returns '' when it wrote profile.md or had nothing to write, else the report's line.
 */
export function writeProfileFile(job: JobRecord) {
  if (hasProfileFile(job) || !job.baseRef || profileLimit(cfg) === 0) return '';
  try {
    const files = filesAt(job.baseRef);
    if (!files) return `profile.md not written: git could not list the files at ${job.baseRef}.`;
    const log = gitTry(['log', '-50', '--format=%s', job.baseRef]);
    const result = projectProfile({ files, subjects: log.ok ? log.out.split('\n') : [] }, cfg);
    if (typeof result.text !== 'string') return '';
    writeJobFile(job, PROFILE_MD, result.text);
    return '';
  } catch (e) {
    return `profile.md not written (${errorCode(e)}).`;
  }
}

const NOTES_MD = 'notes.md';

/** Whether the job folder holds notes.md as a regular file (lstat: a link or a directory is not). */
export function hasNotesFile(job: JobRecord) {
  return jobFileSize(job.id, NOTES_MD) !== null;
}

/** The store's notes for notes.md: { ok: true, notes }, or { ok: false, why }, why being " (<code>)" or ": <problem>". */
function notesForBrief(): { ok: true; notes: ResearchNote[] } | { ok: false; why: string } {
  let text: string | null;
  try { text = readNotesFile(); } catch (e) { return { ok: false, why: ` (${errorCode(e)})` }; }
  const read = readNotes(text);
  return read.ok ? read : { ok: false, why: `: ${read.problem}` };
}

/**
 * Writes notes.md, the fresh research notes of factory/memory/notes.json ranked for this job (jobNotes), after removing
 * any earlier one. The store is read without the lock, and not at all when notes.maxBytes is 0. Never throws: returns
 * '' when it wrote notes.md or there is nothing to write, else the report's line: the read problem, the write failure
 * or jobNotesNote's sentence first, then the removal sentence, joined by one space, either alone when the other is empty.
 */
export function writeNotesFile(job: JobRecord): string {
  let result: JobNotes | { text: null; reason: 'off' | 'error' } = { text: null, reason: 'off' };
  let problem = '';
  try {
    if (notesLimit(cfg) !== 0) {
      const read = notesForBrief();
      const issue = jobText(job, 'issue.md');
      if (read.ok) result = jobNotes(read.notes, { text: `${job.title}\n${typeof issue === 'string' ? issue : ''}`, now: new Date().toISOString() }, cfg);
      else problem = `notes.md not written: factory/memory/notes.json cannot be read${read.why}.`;
    }
  } catch {
    result = { text: null, reason: 'error' };
  }
  const removal = removeEarlier(job, NOTES_MD);
  return jobFileLine(NOTES_MD, { note: problem || jobNotesNote(result), removal, write: writeWhenText(job, NOTES_MD, result.text), after: '' });
}

/**
 * Refreshes an existing repo atlas for create, and returns the note its report adds: '' when the atlas is off (before
 * anything is read), when there is no .factory/atlas.json (nothing is built), or when the refresh was written; a
 * sentence when refreshAtlas could not build it (nothing is written) or anything threw (git, a read, saveAtlas).
 * Never throws, never fails the command, and touches no job state or tracker.
 */
export function refreshAtlasFile(): string {
  try {
    if (atlasLimit(cfg) === 0) return '';
    const previous = readAtlas();
    if (previous === undefined) return '';
    const built = refreshAtlas(previous, trackedFileBytes(ROOT, (files) => atlasModulePaths(files, cfg)), cfg);
    // A build without the error reason has its text.
    if (built.reason === 'error' || built.text === null) return ' The repo atlas was not refreshed: it could not be built.';
    saveAtlas(built.text);
    return '';
  } catch (e) {
    return ` The repo atlas was not refreshed (${errorCode(e)}); run job.mjs atlas to see why.`;
  }
}

/** The notes in factory/memory/notes.json, or an Error that says why they cannot be read. Takes no lock: a write replaces the file whole. */
export function readNoteStore(): ResearchNote[] {
  let read: NotesFileRead;
  try { read = { ok: true, text: readNotesFile() }; } catch (e) { read = { ok: false, code: errorCode(e) }; }
  const store = decideNoteStore(read);
  if (store.kind === 'throw') throw new Error(store.message);
  return store.notes;
}

/** The module prose records, or `{ modules: null, code }` when the file cannot be read, or `{ modules: null, problem }` when readAtlasProse refuses it. Never throws. */
export function proseStore(): { modules: ProseRecord[] } | { modules: null; code: string } | { modules: null; problem: string } {
  let text: string | null;
  try { text = readAtlasProseFile(); } catch (e) { return { modules: null, code: errorCode(e) }; }
  const read = readAtlasProse(text);
  return read.ok ? { modules: read.modules } : { modules: null, problem: read.problem };
}
