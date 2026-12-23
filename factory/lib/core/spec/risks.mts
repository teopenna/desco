// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { fenced } from '../markdown.mts';
import type { FencedLine } from '../markdown.mts';
import { probe } from './probe.mts';
import type { Probe, ProbeCheck } from './probe.mts';

// ---------------------------------------------------------------- risks a Plan names (lessons L87, L113, L96)

/** The text of the spec's named `## ` sections outside code blocks, joined; '' when none is there. */
export function sectionsText(lines: readonly FencedLine[], names: readonly string[]): string {
  const out: string[] = [];
  let keep = false;
  for (const l of lines) {
    const heading = !l.inFence && /^##\s+(.*?)\s*$/.exec(l.line);
    // Group 1 always takes part in a match.
    if (heading) { keep = names.includes((heading[1] ?? '').toLowerCase()); continue; }
    if (keep && !l.inFence) out.push(l.line);
  }
  return out.join('\n');
}

/** What a risk's `answered` reads: the acceptance criteria's text and the Boundary probes section's text. */
interface RiskFacts {
  criteria: string;
  probes: string;
}

/** One risk a Plan can name: what raises it, what answers it, and the message when nothing does. */
interface Risk {
  lesson: string;
  rule: string;
  where: string[];
  found: (text: string) => string | undefined;
  answered: (facts: RiskFacts, hit: string) => boolean;
  message: (words: string) => string;
}

// Each risk: what in the Plan (or the criteria, or the I/O trace) raises it, and what the spec must then state. `found`
// gives the words that raised it, for the message; `answered` reads the criteria and the Boundary probes rows.
const RISKS: Risk[] = [
  {
    lesson: 'L87', rule: 'overlap-unstated', where: ['plan', 'i/o trace'],
    found: (text) => text.match(/\brenameSync\b|\.tmp\b|\.lock\b|\bopenSync\([^)]*['"]wx['"]/)?.[0],
    answered: ({ criteria }) => /\b(?:second run|two runs|same moment|at the same time|concurrent(?:ly)?|at once)\b/i.test(criteria) && /\b(?:pid|process id|unique|per run|differs?|random)\b/i.test(criteria),
    message: (w) => `The Plan writes through ${w}, but no acceptance criterion says what a second run of the same command does at the same moment and how its temporary or lock name differs per run (for example, with the process id).`,
  },
  {
    lesson: 'L113', rule: 'token-rows-missing', where: ['plan', 'acceptance criteria'],
    // Words that say a reader cuts text up, not a token in the sense of a credential.
    found: (text) => text.match(/\b(?:tokeni[sz](?:es?|er|ing)|word boundar(?:y|ies)|lex(?:es|er|ing)|split(?:s|ting)? (?:it |the text |each line )?(?:in)?to (?:words|tokens))\b/i)?.[0],
    answered: ({ probes }) => [/\\t|\btab\b/i, /\\r(?!\\n)|\blone CR\b|\bcarriage return\b/i, /\\u00a0|no-break space|\bNBSP\b/i, /\bunpaired\b|\bunclosed\b|\bunbalanced\b/i].every((re) => re.test(probes)),
    message: (w) => `The spec's reader cuts text into words or tokens ("${w}"), so its ## Boundary probes needs rows whose input holds a tab, a lone CR and a no-break space between two words, and a row with an unpaired delimiter.`,
  },
  {
    lesson: 'L96', rule: 'round-trip-missing', where: ['plan'],
    found: (text) => text.match(/\b(?:job|lessons)\.json\b[^\n]*\b(?:new|adds?|stores?)\b[^\n]*\b(?:field|key)\b|\b(?:new|adds?|stores?)\b[^\n]*\b(?:field|key)\b[^\n]*\b(?:job|lessons)\.json\b/i)?.[0],
    answered: ({ criteria }) => /\bround[- ]trip\b/i.test(criteria),
    message: () => 'The Plan adds a stored field to job.json or lessons.json: a criterion must state the round trip for every writer path (the reader applied to what each writer stored deep-equals what was stored, with the caller\'s cfg passed).',
  },
];

/**
 * What stops a spec for the risks its Plan names: a write through a temporary or lock file with no criterion for a second
 * run at the same moment (L87), a reader that cuts text into tokens with no Boundary probes rows for odd whitespace and an
 * unpaired delimiter (L113), and a new stored field with no round-trip criterion (L96). Pure; never throws.
 */
export function missingRiskCriteria(spec: unknown): ProbeCheck {
  if (typeof spec !== 'string') return { problems: [] };
  const lines = fenced(spec, true);
  const facts = { criteria: sectionsText(lines, ['acceptance criteria']), probes: sectionsText(lines, ['boundary probes']) };
  const problems: Probe[] = [];
  for (const risk of RISKS) {
    const hit = risk.found(sectionsText(lines, risk.where));
    if (hit && !risk.answered(facts, hit)) problems.push(probe(risk.rule, `Lesson ${risk.lesson}: ${risk.message(hit)}`));
  }
  return { problems };
}
