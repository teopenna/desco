// Part of factory/lib/core.mts, split by area: the memory area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isPlain } from '../values.mts';
import { onlyStrings } from './lesson-match.mts';
import { promoteAt, promotionOf } from './promotion.mts';
import type { CheckKind } from './promotion.mts';

const CHECK_TEMPLATES: Readonly<Record<CheckKind, string>> = {
  'slop-rule': 'Add a `slop.rules` entry to `factory/factory.config.json` (`name`, `pattern`, optional `paths`, `message`, `severity`) whose pattern, within the subset `docs/configuration.md` lists under "Project slop rules", matches the added lines this lesson warns about. Use `flag` when it can also match correct code.',
  'spec-done': 'Add a reader in `factory/lib/core.mts`, called by `spec-done` beside `missingIoTrace`, that refuses a spec repeating this mistake, with a test in the `test/core-spec-*.test.mts` file of its rule and a case in `bench/cases/`.',
  'gate-check': 'Add a check the gate runs that fails a build repeating this mistake: a `checks` entry in `factory/factory.config.json`, or a `scanDiff` rule in `factory/lib/core.mts` with a test.',
};
const TITLE_CODE_POINTS = 60;

/** A Markdown code fence for `text`: one backtick longer than its longest run of backticks, and at least three. */
export const fenceFor = (text: string): string => '`'.repeat(Math.max(3, ...(text.match(/`+/g) || []).map((run) => run.length + 1)));

/** The tracker ticket for a waiting lesson (promotionTicket). */
export interface PromotionTicket {
  key: string;
  title: string;
  body: string;
}

/**
 * The tracker ticket for a waiting lesson: `{ key, title, body }`, or null when the lesson is not waiting. `blank`
 * hides local paths; it runs on the lesson text and the draft before the title is cut, so a path is never cut first.
 */
export function promotionTicket(lesson: unknown, cfg: unknown = DEFAULT_CONFIG, blank: unknown = (s: string): string => s): PromotionTicket | null {
  const p = promotionOf(lesson, cfg);
  if (p?.state !== 'waiting' || !isPlain(lesson)) return null;
  const hide = (s: string): string => {
    const out: unknown = typeof blank === 'function' ? blank(s) : s;
    return typeof out === 'string' ? out : s;
  };
  const text = hide(typeof lesson.text === 'string' ? lesson.text : '');
  const draft = p.draft === null ? null : hide(p.draft);
  const digits = typeof lesson.createdAt === 'string' ? lesson.createdAt.replace(/\D/g, '') : '';
  const key = `lesson:${lesson.id}:${digits || '0'}`;
  const points = [...text];
  const title = `Turn lesson ${lesson.id} into a check (${p.kind}): ${points.slice(0, TITLE_CODE_POINTS).join('')}${points.length > TITLE_CODE_POINTS ? '...' : ''}`;
  const agents = onlyStrings(lesson.agents);
  const jobs = onlyStrings(lesson.jobs);
  const fenced = (s: string): string[] => [fenceFor(s), s, fenceFor(s)];
  const body = [
    `A lesson in the factory's memory has gone wrong ${lesson.seen} times, at or over \`memory.promoteAfter\` (${promoteAt(cfg)}). Advice is not working: it needs a check.`,
    '',
    `**The lesson** (${lesson.id}, for ${agents.length ? agents.join(', ') : 'everyone'})`,
    '',
    ...fenced(text),
    '',
    `**Seen in jobs:** ${jobs.length ? jobs.map((j) => `\`${j}\``).join(', ') : 'none recorded'}`,
    '',
    `**Drafted check (${p.kind})**`,
    '',
    ...(draft === null ? [CHECK_TEMPLATES[p.kind]] : fenced(draft)),
    '',
    `**Done when** the check is on the default branch and someone has run \`node factory/bin/job.mjs lesson landed ${lesson.id} --check "<what and where>"\`. Until then, every job whose brief carries this lesson answers it in the \`## Lessons waiting for a check\` table of its spec check. Closing this ticket without a check leaves the lesson waiting.`,
    '',
    '---',
    'Filed automatically by the software factory from its lessons.',
    `Factory-Source: ${key}`,
  ].join('\n');
  return { key, title, body };
}
