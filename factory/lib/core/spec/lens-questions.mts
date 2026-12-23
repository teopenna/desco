// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';
import { leadWith, probe } from './probe.mts';
import type { ProbeCheck } from './probe.mts';
import { labelProblems, labelledItems } from './root-cause.mts';

// ---------------------------------------------------------------- Lens questions (#482)

/**
 * The questions a spec answers for each reviewer lens that looks at a job, before it is built (#482): the section's
 * heading, its labels, and why the lens asks. A job routed to one of these reviewers (job.reviewers) has its spec
 * answer them, so a gap the reviewer would find after the build is found at the spec. Fixed text, in this order.
 */
export const LENS_QUESTIONS = Object.freeze({
  security: Object.freeze({
    heading: 'Security lens',
    labels: Object.freeze(['Who may call it', 'Untrusted input', 'Secrets']),
    asks: Object.freeze([
      'who may call or trigger what this job adds or changes, and what stops anyone else',
      'which input comes from outside the program (a user, a request, a file, another service) and how the plan checks it',
      'which credentials, tokens or keys it reads, stores or logs, and how they stay out of logs, errors and the repository',
    ]),
  }),
  privacy: Object.freeze({
    heading: 'Privacy lens',
    labels: Object.freeze(['Personal data', 'Where it goes', 'How long it is kept']),
    asks: Object.freeze([
      'which personal data it reads or stores (names, emails, addresses, identifiers, anything that points to a person)',
      'where that data goes: logs, error messages, files, other services, analytics',
      'how long it is kept and how it is deleted',
    ]),
  }),
  architecture: Object.freeze({
    heading: 'Architecture lens',
    labels: Object.freeze(['Boundary crossed', 'Owner of new state', 'Dependency direction']),
    asks: Object.freeze([
      'which module or service boundary the change crosses, and through which interface',
      'which module owns each piece of new state, and who else may write it',
      'which new dependencies it adds between modules, and that they point the way the codebase already does',
    ]),
  }),
});

/** A reviewer lens a spec answers questions for: a key of LENS_QUESTIONS. */
export type Lens = keyof typeof LENS_QUESTIONS;

const isLens = (name: string): name is Lens => Object.hasOwn(LENS_QUESTIONS, name);

/** The lenses (keys of LENS_QUESTIONS) a job's reviewers include, in LENS_QUESTIONS order; [] for anything else. Each reviewer is a name or a { name } entry. */
export function specLenses(reviewers: unknown): Lens[] {
  if (!Array.isArray(reviewers)) return [];
  const names = new Set(reviewers.map((r: unknown) => (typeof r === 'string' ? r : isPlain(r) ? r.name : null)));
  return Object.keys(LENS_QUESTIONS).filter((lens): lens is Lens => isLens(lens) && names.has(lens));
}

const LENS_WHY = 'This job goes to the {lens} reviewer, so its spec answers that lens\'s questions before the build, where a gap costs least.';
const LENS_FORMAT = 'See "Lens questions" in .claude/agents/factory-spec.md.';
const lensShape = ({ heading, labels }: { heading: string; labels: readonly string[] }): string => `The "## ${heading}" section holds ${labels.length} column-0 list items, each once and each saying something: ${labels.map((l) => `"- ${l}: ..."`).join(', ')}. Where one does not apply, say why in a sentence; a bare "none" or "n/a" says nothing.`;

/**
 * What stops a spec at spec-done when its job goes to the security, privacy or architecture reviewer (#482): for each
 * such lens (specLenses), a readable "## <Lens> lens" section with every label of LENS_QUESTIONS once and not empty, read
 * as missingRootCause reads its section. Nothing when no such reviewer looks at the job. Code checks the shape only;
 * the spec check judges the answers. Pure; never throws.
 */
export function missingLensAnswers(spec: unknown, reviewers: unknown): ProbeCheck {
  try {
    const problems = specLenses(reviewers).flatMap((lens) => {
      const q = LENS_QUESTIONS[lens];
      const why = LENS_WHY.replace('{lens}', lens);
      const items = typeof spec === 'string' ? labelledItems(spec, q.heading, q.labels) : null;
      if (!items) return [probe(`${lens}-lens-missing`, `${why} Add a "## ${q.heading}" section. ${lensShape(q)} ${LENS_FORMAT}`)];
      const found = labelProblems(items, q.heading, `${lens}-lens`, LENS_FORMAT, lensShape(q));
      leadWith(found, why);
      return found;
    });
    return { problems };
  } catch {
    return { problems: [] };
  }
}
