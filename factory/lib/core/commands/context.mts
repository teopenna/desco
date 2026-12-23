// Part of factory/lib/core.mts, split by area: the commands area (#588), what the note, prose and atlas commands of the
// job program decide, and the lines the job's atlas.md and notes.md helpers report. Each function takes the facts its
// command gathered, and returns what the command must do; the commands (factory/cli/job/note.mts, prose.mts, atlas.mts
// and context-files.mts) only apply it. The policy of the stores themselves (a note's checks, a prose record's, how an
// atlas is built) stays in the context area, called from here. A refusal the context area throws comes back as a
// Thrown, which the command throws again under its lock, so the lock is released as before. Callers import from core.mts.
import {
  addNote,
  atlasHash,
  atlasLimit,
  atlasModulePaths,
  atlasProseText,
  buildAtlas,
  findNotes,
  noteFreshness,
  notesText,
  prosePathShown,
  readNotes,
  refreshAtlas,
  removeAtlasProse,
  removeNote,
  renderNote,
  renderNoteList,
  setAtlasProse,
  updateNote,
} from '../context/index.mts';
import { dig, lookup } from '../values.mts';
import type { AtlasBuild, NoteChange, ProseChange, ProseRecord, ResearchNote } from '../context/index.mts';
import type { FlagInput, Refusal } from './feedback.mts';
import type { Thrown } from './planner.mts';
import type { SayLines } from './team.mts';

/** A command line as these decisions read it: the words after the action's name, each flag's last value, and every flag in order. */
interface CommandLine {
  readonly words: readonly string[];
  readonly flags: Readonly<Record<string, FlagInput>>;
}

/** What a store change saves, and what the command says once the store's lock is released. */
export interface StoreSave {
  readonly kind: 'save';
  readonly text: string;
  readonly message: string;
}

/** A context-area call that throws its refusal, as a Thrown with the message the job program would print for it. */
function thrownBy<T>(fn: () => T): { readonly kind: 'ok'; readonly value: T } | Thrown {
  try {
    return { kind: 'ok', value: fn() };
  } catch (e) {
    return { kind: 'throw', message: String(dig(e, 'message')) };
  }
}

// ---------------------------------------------------------------- note

const NOTE_USAGE = `Usage: note add --topic <topic> --fact "<fact>" --source "<url|command|path>" [--fresh-days <1-3650>] [--job <job>]
       note update <id> [--fact "..."] [--source "..."] [--fresh-days <1-3650|default>]   (at least one)
       note verify <id>   |   note remove <id>   |   note list   |   note show <id|topic>`;
// The flags each note action takes; an action not listed here is not one.
const NOTE_FLAGS: Record<string, string[]> = { add: ['topic', 'fact', 'source', 'fresh-days', 'job'], update: ['fact', 'source', 'fresh-days'], verify: [], remove: [], list: [], show: [] };

/** --fresh-days as the context area reads it: null for default, a number for digits, else the text, which it refuses. */
const freshDaysFlag = (v: FlagInput): number | FlagInput | null => (v === 'default' ? null : /^[0-9]+$/.test(String(v)) ? Number(v) : v);

/** The fields update and verify change, in the order they are given to updateNote; a field not given is absent. */
export interface NoteUpdate {
  readonly fact?: FlagInput;
  readonly source?: FlagInput;
  readonly freshDays?: number | FlagInput | null;
}

/** A note action that reads the store without its lock. */
export type NoteRead = { readonly kind: 'list' } | { readonly kind: 'show'; readonly ref: string };

/** A note action that changes the store under its lock; add names the job to load in `job` when --job is given. */
export type NoteChangeStart =
  | { readonly kind: 'remove'; readonly ref: string }
  | { readonly kind: 'add'; readonly job: string | undefined; readonly topic: FlagInput; readonly fact: FlagInput; readonly source: FlagInput; readonly freshDays: number | FlagInput | null | undefined }
  | { readonly kind: 'update'; readonly ref: string; readonly verb: 'Verified' | 'Updated'; readonly changes: NoteUpdate };

/** The note command's first decision: a refusal, or the action to take, before the job is loaded or the clock read. */
export type NoteStart = Refusal | NoteRead | NoteChangeStart;

/**
 * Decides whether `note <action> <words> --flags` is a note action it can run: the action must be one, with no word
 * (add and list) or one (the others), only the flags it takes, each with a value, and update at least one of them.
 */
export function decideNoteStart(line: CommandLine): NoteStart {
  const [action = '', ...words] = line.words;
  const { flags } = line;
  const allowed = lookup(NOTE_FLAGS, action);
  if (!allowed) return { kind: 'refuse', message: NOTE_USAGE };
  if (words.length !== (action === 'add' || action === 'list' ? 0 : 1)) return { kind: 'refuse', message: NOTE_USAGE };
  const given = Object.keys(flags);
  const stray = given.find((f) => !allowed.includes(f));
  if (stray) return { kind: 'refuse', message: `note ${action} does not take --${stray}.` };
  const bare = given.find((f) => flags[f] === true);
  if (bare) return { kind: 'refuse', message: `--${bare} needs a value.` };
  if (action === 'update' && !given.length) return { kind: 'refuse', message: NOTE_USAGE };
  const ref = words[0] ?? '';
  const job = flags.job;
  if (action === 'list') return { kind: 'list' };
  if (action === 'show') return { kind: 'show', ref };
  if (action === 'remove') return { kind: 'remove', ref };
  if (action === 'add') {
    const days = flags['fresh-days'];
    return { kind: 'add', job: typeof job === 'string' ? job : undefined, topic: flags.topic, fact: flags.fact, source: flags.source, freshDays: days === undefined ? undefined : freshDaysFlag(days) };
  }
  const changes: { fact?: FlagInput; source?: FlagInput; freshDays?: number | FlagInput | null } = {};
  if (flags.fact !== undefined) changes.fact = flags.fact;
  if (flags.source !== undefined) changes.source = flags.source;
  if (flags['fresh-days'] !== undefined) changes.freshDays = freshDaysFlag(flags['fresh-days']);
  return { kind: 'update', ref, verb: action === 'verify' ? 'Verified' : 'Updated', changes };
}

/** The facts a note action reads: the time (an ISO string), the config and how the job program is run. */
export interface NoteFacts {
  readonly now: string;
  readonly cfg: unknown;
  readonly self: string;
}

/** Decides what note list and note show print of the store's notes: every note, or the notes `ref` names, refused when none does. */
export function decideNoteRead(action: NoteRead, notes: readonly ResearchNote[], facts: NoteFacts): Refusal | SayLines {
  if (action.kind === 'list') return { kind: 'say', lines: [renderNoteList(notes, facts.now, facts.cfg)] };
  const found = findNotes(notes, action.ref, facts.now, facts.cfg);
  if (!found.length) return { kind: 'refuse', message: `No research note matches "${action.ref}". Run: ${facts.self} note list` };
  return { kind: 'say', lines: [found.map((n) => renderNote(n, facts.now, facts.cfg)).join('\n\n')] };
}

/**
 * Decides how note add, update, verify or remove changes the store's `notes`, read under its lock: the context area's
 * refusal, or the store's new text and what to say once it is saved. `job` is the id of the job --job loaded.
 */
export function decideNoteChange(action: NoteChangeStart, notes: readonly ResearchNote[], facts: { readonly now: string; readonly cfg: unknown; readonly job: string | undefined }): Thrown | StoreSave {
  const { now, cfg } = facts;
  const until = (note: ResearchNote): string => String(noteFreshness(note, now, cfg).staleAt).slice(0, 10);
  const change = thrownBy((): NoteChange => {
    if (action.kind === 'remove') return removeNote(notes, action.ref);
    if (action.kind === 'add') return addNote(notes, { topic: action.topic, fact: action.fact, source: action.source, freshDays: action.freshDays, job: facts.job }, now, cfg);
    return updateNote(notes, action.ref, action.changes, now, cfg);
  });
  if (change.kind === 'throw') return change;
  const { note } = change.value;
  const message = action.kind === 'remove'
    ? `Removed note ${note.id}. It stays in git history if factory/memory/notes.json was committed with it.`
    : action.kind === 'add' ? `Added note ${note.id} (fresh until ${until(note)}).` : `${action.verb} note ${note.id} (fresh until ${until(note)}).`;
  return { kind: 'save', text: notesText(change.value.notes), message };
}

/** The error a note change stops with when notes.json cannot be written (`code`: errorCode of the failure). */
export function notesWriteFailure(code: string): string {
  return `Could not write factory/memory/notes.json (${code}); the store was not changed.`;
}

/** How factory/memory/notes.json was read: its text (null when there is none), or errorCode of the failure. */
export type NotesFileRead = { readonly ok: true; readonly text: string | null } | { readonly ok: false; readonly code: string };

/** Decides whether the notes store can be used: its notes, or the error the command stops with when it cannot be read or readNotes refuses it. */
export function decideNoteStore(read: NotesFileRead): Thrown | { readonly kind: 'notes'; readonly notes: ResearchNote[] } {
  if (!read.ok) return { kind: 'throw', message: `factory/memory/notes.json cannot be read (${read.code}). Nothing was changed.` };
  const notes = readNotes(read.text);
  if (!notes.ok) return { kind: 'throw', message: `factory/memory/notes.json cannot be read: ${notes.problem}. Nothing was changed. Fix the file by hand, or restore it with git checkout factory/memory/notes.json.` };
  return { kind: 'notes', notes: notes.notes };
}

// ---------------------------------------------------------------- prose

const PROSE_USAGE = `Usage: prose set <path> --purpose "<one line>" [--convention "<one line>"]... [--job <job>]
       prose remove <path>`;
// The flags each prose action takes; an action not listed here is not one.
const PROSE_FLAGS: Record<string, string[]> = { set: ['purpose', 'convention', 'job'], remove: [] };
const PROSE_NAME = 'factory/memory/atlas-prose.json';

/** prose set before the job is loaded: the module's path, --purpose, the --convention values in order, and --job to load when given. */
export interface ProseSetStart {
  readonly kind: 'set';
  readonly path: string;
  readonly purpose: FlagInput;
  readonly conventions: readonly FlagInput[];
  /** --job as given: a bare one is only possible on a quiet run, which checks no flag, and is loaded as it is. */
  readonly job: FlagInput;
}

/** The prose command's first decision: a refusal, remove the record for `path`, or set it. */
export type ProseStart = Refusal | { readonly kind: 'remove'; readonly path: string } | ProseSetStart;

/**
 * Decides whether `prose <action> <path> --flags` is a prose action it can run: set or remove with one path, only
 * the flags the action takes, each with a value, --purpose and --job at most once, and set with --purpose. Every
 * flag is checked in `repeated`, which a command run quietly for a ticket comment does not have.
 */
export function decideProseStart(line: CommandLine & { readonly repeated: readonly (readonly [string, FlagInput])[] }): ProseStart {
  const [action = '', ...words] = line.words;
  const { flags, repeated } = line;
  const allowed = lookup(PROSE_FLAGS, action);
  const [path] = words;
  if (!allowed || path === undefined || words.length !== 1) return { kind: 'refuse', message: PROSE_USAGE };
  const stray = repeated.find(([flag]) => !allowed.includes(flag));
  if (stray) return { kind: 'refuse', message: `prose ${action} does not take --${stray[0]}.` };
  const bare = repeated.find(([, value]) => value === true);
  if (bare) return { kind: 'refuse', message: `--${bare[0]} needs a value.` };
  const twice = ['purpose', 'job'].find((flag) => repeated.filter(([f]) => f === flag).length > 1);
  if (twice) return { kind: 'refuse', message: `--${twice} may be given once.` };
  if (action === 'remove') return { kind: 'remove', path };
  if (flags.purpose === undefined) return { kind: 'refuse', message: 'prose set needs --purpose.' };
  const conventions = repeated.filter(([flag]) => flag === 'convention').map(([, value]) => value);
  return { kind: 'set', path, purpose: flags.purpose, conventions, job: flags.job };
}

/** prose set's tree: the folder whose tracked files are read, how its errors name it, and the job recorded. */
export interface ProseTarget {
  readonly kind: 'tree';
  readonly root: string;
  readonly where: string;
  readonly job: string | null;
}

/**
 * Decides which tree prose set describes: the worktree of the job --job loaded (refused unless it is a folder,
 * `worktreeIsFolder`), else the main checkout at `mainRoot`.
 */
export function decideProseTarget(job: { readonly id: string; readonly worktree?: unknown } | null, facts: { readonly worktreeIsFolder: boolean; readonly mainRoot: string }): Refusal | ProseTarget {
  if (!job) return { kind: 'tree', root: facts.mainRoot, where: 'the main checkout', job: null };
  if (!facts.worktreeIsFolder || typeof job.worktree !== 'string') return { kind: 'refuse', message: `Job ${job.id} has no worktree; run prose set without --job to describe the main checkout's file.` };
  return { kind: 'tree', root: job.worktree, where: `job ${job.id}'s worktree`, job: job.id };
}

/** How atlas-prose.json was read (proseStore): its records, errorCode of a read failure, or readAtlasProse's problem. */
export type ProseStoreRead = { readonly modules: ProseRecord[] } | { readonly modules: null; readonly code: string } | { readonly modules: null; readonly problem: string };

/** Decides whether the prose store can be changed, read under its lock: its records, or the error the command stops with. */
export function decideProseStore(read: ProseStoreRead): Thrown | { readonly kind: 'modules'; readonly modules: readonly ProseRecord[] } {
  if ('code' in read && read.code) return { kind: 'throw', message: `${PROSE_NAME} cannot be read (${read.code}). Nothing was changed.` };
  if ('problem' in read && read.problem) return { kind: 'throw', message: `${PROSE_NAME} cannot be read: ${read.problem}. Nothing was changed. Fix the file by hand, or restore it with git checkout ${PROSE_NAME}.` };
  // proseStore gives modules whenever it gives no code or problem.
  if (read.modules === null) return { kind: 'throw', message: `${PROSE_NAME} cannot be read. Nothing was changed.` };
  return { kind: 'modules', modules: read.modules };
}

/** Decides what prose remove saves: the store without `path`'s record, or the context area's refusal. */
export function decideProseRemove(modules: readonly ProseRecord[], path: string): Thrown | StoreSave {
  const change = thrownBy((): ProseChange => removeAtlasProse(modules, path));
  if (change.kind === 'throw') return change;
  return { kind: 'save', text: atlasProseText(change.value.modules), message: `Removed the prose for ${path}. It stays in git history if ${PROSE_NAME} was committed with it.` };
}

/** What `git ls-files -z` gave under the tree: its paths, or git's exit status (a number when it ran) and errorCode of the failure. */
export type ProseListing = { readonly ok: true; readonly files: readonly string[] } | { readonly ok: false; readonly status: unknown; readonly code: string };

/** prose set once the tree is listed: its atlas modules, and whether `path`'s file is to be hashed (only when it is one of them). */
export interface ProseModules {
  readonly kind: 'modules';
  readonly modulePaths: string[];
  readonly stamp: boolean;
}

/** Decides what prose set does with the tree's tracked files: stop when git could not list them (never with git's stderr), else its atlas modules and whether to hash `path`. */
export function decideProseListed(path: string, listing: ProseListing, facts: { readonly where: string; readonly cfg: unknown }): Thrown | ProseModules {
  if (!listing.ok) {
    const why = typeof listing.status === 'number' ? `git exited with ${listing.status}` : listing.code;
    return { kind: 'throw', message: `Could not list the tracked files of ${facts.where} (${why}); nothing was recorded.` };
  }
  const modulePaths = atlasModulePaths([...listing.files], facts.cfg);
  return { kind: 'modules', modulePaths, stamp: modulePaths.includes(path) };
}

/** How the module's file was read for its stamp: not a regular file, a read that failed with errorCode `code`, or its bytes. */
export type ProseFileRead = { readonly kind: 'not-file' } | { readonly kind: 'unreadable'; readonly code: string } | { readonly kind: 'bytes'; readonly bytes: Uint8Array };

/** Decides the stamp of the module at `path`: the atlasHash of its bytes, or the error when it is not a regular file or cannot be read. */
export function decideProseStamp(path: string, read: ProseFileRead): Thrown | { readonly kind: 'stamp'; readonly sha256: string | null } {
  const shown = prosePathShown(path);
  if (read.kind === 'not-file') return { kind: 'throw', message: `${shown} is not a regular file; nothing was recorded.` };
  if (read.kind === 'unreadable') return { kind: 'throw', message: `${shown} cannot be read (${read.code}); nothing was recorded.` };
  return { kind: 'stamp', sha256: atlasHash(read.bytes) };
}

/** Decides what prose set saves: the store with the record for start.path set at `now` (an ISO string), or the context area's refusal. */
export function decideProseSet(modules: readonly ProseRecord[], start: ProseSetStart, facts: { readonly sha256: string | null; readonly modulePaths: readonly string[]; readonly job: string | null; readonly now: string }): Thrown | StoreSave {
  const { path } = start;
  const change = thrownBy((): ProseChange => setAtlasProse(modules, { path, sha256: facts.sha256, purpose: start.purpose, conventions: [...start.conventions], job: facts.job, modulePaths: [...facts.modulePaths] }, facts.now));
  if (change.kind === 'throw') return change;
  return { kind: 'save', text: atlasProseText(change.value.modules), message: `Recorded prose for ${path} (stamped ${String(change.value.record.sha256).slice(0, 12)}).` };
}

/** The error a prose change stops with when atlas-prose.json cannot be written (`code`: errorCode of the failure). */
export function proseWriteFailure(code: string): string {
  return `Could not write ${PROSE_NAME} (${code}); the store was not changed.`;
}

// ---------------------------------------------------------------- atlas

/** The atlas command's first decision: say the atlas is off, or build it, reading the stored atlas first unless --full. */
export type AtlasStart = SayLines | { readonly kind: 'build'; readonly full: boolean; readonly readStored: boolean };

/** Decides whether the atlas command builds anything: not when atlas.maxBytes is 0. Any value of --full forces the full build, and the stored file is then never read. */
export function decideAtlasStart(cfg: unknown, full: FlagInput): AtlasStart {
  if (atlasLimit(cfg) === 0) return { kind: 'say', lines: ['The atlas is off (atlas.maxBytes is 0): nothing was built or written.'] };
  const forced = full !== undefined;
  return { kind: 'build', full: forced, readStored: !forced };
}

/** The atlas to write, and the report: its summary after "Atlas <saved>: .factory/atlas.json. ", then the lines after it. */
export interface AtlasSave {
  readonly kind: 'save';
  readonly text: string;
  readonly summary: string;
  readonly after: readonly string[];
}

/** The facts the atlas command gathers: the tracked files with their bytes, the stored atlas (read only for a refresh), the number of tracked atlas modules, the config. */
export interface AtlasBuildInput {
  readonly tracked: unknown;
  readonly stored: unknown;
  readonly picked: number;
  readonly cfg: unknown;
}

/**
 * Decides the atlas the command writes: refreshAtlas of the stored atlas, or buildAtlas with --full; refused when it
 * could not be built. The report counts the entries, those read as JavaScript or TypeScript and their names, says how
 * it was made, how many tracked paths were skipped, and each path the secrets scan withheld.
 */
export function decideAtlasBuild(start: { readonly full: boolean }, input: AtlasBuildInput): Refusal | AtlasSave {
  const refreshed = start.full ? null : refreshAtlas(input.stored, input.tracked, input.cfg);
  const built: AtlasBuild = refreshed ?? buildAtlas(input.tracked, input.cfg);
  // A build without the error reason has its atlas and text.
  if (built.reason === 'error' || built.atlas === null || built.text === null) return { kind: 'refuse', message: 'The atlas could not be built; nothing was written.' };
  const { entries } = built.atlas;
  // An entry is read as JavaScript or TypeScript exactly when buildAtlas or refreshAtlas gave it names or withheld them.
  const sources = entries.filter((e) => e.names || e.withheld).length;
  const names = entries.reduce((sum, e) => sum + (e.names?.length ?? 0), 0);
  const how = start.full ? 'Full rebuild (--full).'
    : refreshed?.mode === 'incremental' ? `Reused: ${refreshed.reused}, rebuilt: ${refreshed.rebuilt}, dropped: ${refreshed.dropped}, callers re-read: ${refreshed.relinked}.`
      : refreshed?.why === 'no-atlas' ? 'Full rebuild (no atlas).' : 'Full rebuild (the atlas on disk could not be read).';
  const skipped = input.picked - entries.length;
  return {
    kind: 'save',
    text: built.text,
    summary: `Entries: ${entries.length}, read as JavaScript or TypeScript: ${sources}, names: ${names}.`,
    after: [
      how,
      ...(skipped > 0 ? [`Skipped tracked paths that are not regular files or could not be read: ${skipped}.`] : []),
      ...built.withheld.map((w) => `Withheld by the secrets scan: ${w.path} (${w.rules.join(', ')}).`),
    ],
  };
}

/** Decides what the atlas command says once saveAtlas answered `saved` ('written' or 'unchanged'), or the error when it threw with errorCode `code`. */
export function decideAtlasSaved(save: AtlasSave, saved: { readonly ok: true; readonly how: string } | { readonly ok: false; readonly code: string }): Refusal | SayLines {
  if (!saved.ok) return { kind: 'refuse', message: `Could not write .factory/atlas.json (${saved.code}); the atlas on disk was not changed.` };
  return { kind: 'say', lines: [`Atlas ${saved.how}: .factory/atlas.json. ${save.summary}`, ...save.after] };
}

// ---------------------------------------------------------------- atlas.md and notes.md

/** How removing an earlier job file went: removed, or failed (`missing` when there was none) with errorCode `code`. */
export type JobFileRemoval = { readonly ok: true } | { readonly ok: false; readonly missing: boolean; readonly code: string };

/** How writing the job file went: not tried (nothing to write), written, or failed with errorCode `code`. */
export type JobFileWritten = { readonly kind: 'none' } | { readonly kind: 'written' } | { readonly kind: 'failed'; readonly code: string };

/**
 * The report line of a job file that is replaced (atlas.md, notes.md): the write failure or `note` (why nothing was
 * written, '' when it was) first, then the removal failure, then `after`, the empty ones left out, joined by one space.
 */
export function jobFileLine(name: string, outcome: { readonly note: string; readonly removal: JobFileRemoval; readonly write: JobFileWritten; readonly after: string }): string {
  const written = outcome.write.kind === 'failed' ? `${name} not written: it could not be written (${outcome.write.code}).` : outcome.note;
  const removed = !outcome.removal.ok && !outcome.removal.missing ? `An earlier ${name} could not be removed (${outcome.removal.code}).` : '';
  return [written, removed, outcome.after].filter(Boolean).join(' ');
}

/** Decides the prose atlas.md shows: the store's records, or none and the sentence the report adds when the store cannot be read. */
export function atlasProseUse(read: ProseStoreRead): { readonly prose: ProseRecord[] | null; readonly note: string } {
  if (read.modules) return { prose: read.modules, note: '' };
  return { prose: null, note: `Recorded module prose was left out of atlas.md: factory/memory/atlas-prose.json cannot be read (${'code' in read ? read.code : read.problem}).` };
}
