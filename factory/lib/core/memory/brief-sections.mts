// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { ticketRef } from '../base.mts';
import { LESSON_AGENTS } from '../config/index.mts';
import { charterGlobs } from '../paths.mts';
import { isPlain } from '../values.mts';
import { promoteAt, promotionOf } from './promotion.mts';
import type { StoredLesson } from './lesson-match.mts';

export const AGENT_LABEL: Record<string, string> = { all: 'Everyone', intake: 'Intake', design: 'Design', spec: 'Spec writer', grill: 'Spec check', builder: 'Builder', reviewers: 'Reviewers', approver: 'Approver' };

export function lessonLines(lessons: readonly unknown[], groups: readonly string[] = LESSON_AGENTS): string[] {
  const out: string[] = [];
  for (const agent of groups) {
    const mine = lessons.filter((l): l is StoredLesson => isPlain(l) && Array.isArray(l.agents) && l.agents.includes(agent));
    if (!mine.length) continue;
    out.push(`**${AGENT_LABEL[agent]}**`, ...mine.map((l) => `- ${l.text}${Number(l.seen) > 1 ? ` (this has gone wrong ${l.seen} times)` : ''} [${l.id}]`), '');
  }
  return out;
}

const CHARTER_LISTED = 20;
// The brief's pointer to atlas.md (#322): no per-command data, so a brief stays a byte prefix of its next round's.
export const ATLAS_POINTER = [
  '## Repo atlas', '',
  "`atlas.md` in this folder lists the repository's modules: for each, its exported names, the line each is declared on, and the files that import and use it. Search it or read it before you open a file in the worktree, and open a file only when the atlas does not answer your question. Files this job's worktree has changed since the atlas was built are listed there without an entry: open those.",
  '',
];
// The brief's pointer to profile.md (#470): fixed text, like ATLAS_POINTER, so a brief stays a byte prefix of its next round's.
export const PROFILE_POINTER = [
  '## Project profile', '',
  "`profile.md` in this folder says how this project is laid out: its languages, where its tests live and how they are named, the checks the gate runs, its file-name style, its lint and format settings, its commit style, and the files too large to read whole. Read it before you list folders or open files to find these out.",
  '',
];
/** The stages told to read notes.md and to record research notes (#324): the ones that look facts up outside the repository. */
export const NOTE_ROLES = ['design', 'spec', 'grill', 'builder'];
// The brief's pointer to notes.md (#324): fixed text, like ATLAS_POINTER, so the notes' own dates never enter a brief.
export const NOTES_POINTER = [
  '## Research notes', '',
  '`notes.md` in this folder holds research notes: facts earlier jobs found outside this repository, each with its source and each still fresh. Before you research how a library, tool, platform or standard behaves, check there first. After you research such a fact and it took real effort, record it with `node factory/bin/job.mjs note add` when your agent file says to.',
  '',
];
/** The brief's "Product charter" section: the charter files on the base branch, or null when they could not be listed. */
export function charterLines(charter: unknown, cfg?: Parameters<typeof charterGlobs>[0]): string[] {
  const globs = charterGlobs(cfg);
  if (!globs.length || (Array.isArray(charter) && !charter.length)) return [];
  const head = ['## Product charter', ''];
  if (!Array.isArray(charter)) {
    return [...head, `The factory could not list the charter files on the base branch. If any of these exist at the repository root, read them yourself and treat them as binding: ${globs.map((g) => `\`${g}\``).join(', ')}.`, ''];
  }
  const files: readonly unknown[] = charter;
  const more = files.length - CHARTER_LISTED;
  return [
    ...head,
    'These files on the base branch say what the product is and how it must be built. They are binding: build to them and do not contradict them. If the ticket needs one of them changed or contradicted, say so in your output instead of doing it silently. Any change to one of them goes to a human.',
    '', ...files.slice(0, CHARTER_LISTED).map((p) => `- \`${p}\``), ...(more > 0 ? [`- and ${more} more`] : []), '',
  ];
}

/** The brief's "## Lessons waiting for a check" section. */
export function waitingLines(waiting: readonly unknown[], specCheck: unknown, cfg: unknown): string[] {
  const sentence = specCheck
    ? 'Until it lands, the spec check answers each one in the "## Lessons waiting for a check" table of `grill-<n>.md`, and `job.mjs grill` refuses the file without a readable row for each. Spec writer: meet each one in the spec.'
    : 'This job has no spec check to hold it to them, so read each one before you start.';
  const line = (l: unknown): string[] => {
    const p = promotionOf(l, cfg);
    if (p === null || !isPlain(l)) return [];
    return [`- [${l.id}] ${l.text} (gone wrong ${l.seen} times; drafted check: ${p.kind}; ${p.issue === null ? 'ticket not filed yet' : `ticket ${ticketRef(p.issue)}`})`];
  };
  return ['## Lessons waiting for a check', '', `These mistakes have happened ${promoteAt(cfg)} or more times, and the check that would catch them has not landed yet. ${sentence}`, '', ...waiting.flatMap(line), ''];
}
