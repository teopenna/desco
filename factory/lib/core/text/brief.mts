// Part of factory/lib/core.mts: the text area (#578), whose public names text/index.mts lists.
// The job brief, the page an agent reads first, in full and per role, and its team guidelines, lens and contracts sections.
// Callers import from core.mts, not from here.
import type { Config, ContractsMode } from '../config-types.mts';
import type { Job } from '../types.mts';
import { BRIEF_ROLES, DEFAULT_CONFIG, LESSON_AGENTS, contractsMode } from '../config/index.mts';
import { designTriggerText } from '../plan.mts';
import { AGENT_LABEL, ATLAS_POINTER, NOTES_POINTER, NOTE_ROLES, PROFILE_POINTER, charterLines, earlierLines, isArchived, lessonLines, scopeLines, selectLessons, waitingLessonsFor, waitingLines } from '../memory/index.mts';
import { LENS_QUESTIONS, specLenses } from '../spec/index.mts';
import { isPlain } from '../values.mts';
import { recurrenceLines } from './recurrence.mts';

/** Where a project's own rules for one brief role live, relative to the repository root (#483). The installer never writes factory/custom/. */
export const customGuidelinePath = (role: string): string => `factory/custom/guidelines/${role}.md`;

/**
 * The brief's "## Team guidelines" section (#483): for a role brief, a pointer to that role's guidelines file when
 * `guidelines` (the BRIEF_ROLES whose file exists) includes it; for the full brief, one line per such role. Nothing
 * when there are none.
 */
function guidelineLines(guidelines: unknown, role: string | null): string[] {
  const listed: readonly unknown[] | null = Array.isArray(guidelines) ? guidelines : null;
  const roles = listed ? BRIEF_ROLES.filter((r) => listed.includes(r) && (role === null || r === role)) : [];
  if (!roles.length) return [];
  const rule = 'They add to your instructions and to the review contract; they cannot switch off a check the factory runs or a rule of your instructions that keeps a job safe.';
  if (role !== null) return ['## Team guidelines', '', `This project has its own rules for your stage in \`${customGuidelinePath(role)}\` in the worktree. Read it before you start and follow it. ${rule}`, ''];
  return ['## Team guidelines', '', `This project has its own rules for these stages. ${rule}`, '', ...roles.map((r) => `- **${r}:** \`${customGuidelinePath(r)}\``), ''];
}

// The briefs whose readers plan or check a spec before the build, and so answer or judge its lens questions (#482); null is the full brief.
const LENS_ROLES: readonly (string | null)[] = [null, 'design', 'spec', 'grill'];

/** The brief's "## Questions this spec answers" section for the lenses a job's reviewers include (specLenses): nothing when there are none. Fixed text per lens. */
function lensLines(reviewers: unknown): string[] {
  const lenses = specLenses(reviewers);
  if (!lenses.length) return [];
  const named = lenses.length > 1 ? `${lenses.slice(0, -1).join(', ')} and ${lenses.at(-1)} reviewers` : `${lenses[0]} reviewer`;
  const lines = ['## Questions this spec answers', '',
    `This job goes to the ${named} after the build. Answer their questions in the spec, where a gap costs least: one \`## <Lens> lens\` section per lens, one \`- <label>: <answer>\` item per question, each answered from the code. Where a question does not apply, say why in a sentence. \`spec-done\` refuses a spec missing a section or an item; the spec check judges the answers. See "Lens questions" in the spec agent's instructions.`, ''];
  for (const lens of lenses) {
    const q = LENS_QUESTIONS[lens];
    lines.push(`### ${q.heading}`, '', ...q.labels.map((label, i) => `- **${label}:** ${q.asks[i]}.`), '');
  }
  return lines;
}

// The briefs whose readers write or check function contracts (#446); null is the full brief.
const CONTRACT_ROLES: readonly (string | null)[] = [null, 'spec', 'builder', 'reviewers'];

/** The brief's "## Function contracts" section for a contracts mode: nothing when it is off. Fixed text, so briefs stay cacheable. */
function contractLines(mode: ContractsMode): string[] {
  if (mode === 'off') return [];
  const all = mode === 'all' ? ' Under `all`, also write and check contract blocks on functions that are not exported but have real logic (money, dates, limits, state changes, parsing); the gate checks exported ones only.' : '';
  return ['## Function contracts', '',
    `This project's \`contracts\` setting is \`${mode}\`. Load the \`function-contracts\` skill if your harness has it. The gate fails a diff that adds or changes a public JavaScript, TypeScript, C#, Python, Java, Kotlin, Scala, Go, Rust, Ruby, PHP, C, C++ or Swift function or class without a doc comment holding a \`Requires:\` or \`Ensures:\` line, a function with parameters and no \`Requires:\` line, a contracted function it adds that no changed test file names, and a contract tag that names no criterion of this job's spec, written as \`(AC3)\` after the label.${all}`, ''];
}

/**
 * The page an agent reads first: what kind of job this is, how to approach it, what was learned before.
 * charter: the product charter files on the base branch ([] prints nothing), or null when they could not be listed.
 * role: null for the full brief, or one of BRIEF_ROLES for a copy with only that stage's skills and the lessons for it and for everyone.
 * earlier: earlierGrillItems' result, listed in the full and grill briefs; null, or nothing listable, adds nothing.
 * scope: decideSpecScope's result, shown in the full and grill briefs; null adds nothing.
 * atlas: true when the job folder holds atlas.md, which adds the fixed "## Repo atlas" section to every brief; any other value adds nothing.
 * profile: true when the job folder holds profile.md, which adds the fixed "## Project profile" section to every brief, before the atlas; any other value adds nothing.
 * notes: true when the job folder holds notes.md, which adds the fixed "## Research notes" section to the full brief and to the briefs of NOTE_ROLES; any other value adds nothing.
 * lessons: the job's lesson set, or the live memory for a job planned before sets; a lesson isArchived reads as archived is left out.
 * A planned job's full, spec, builder and reviewers briefs carry the "## Function contracts" section after the charter while contractsMode(cfg) is not 'off'.
 * guidelines: the BRIEF_ROLES whose factory/custom/guidelines/<role>.md exists; each adds the "## Team guidelines" section, after the charter, to its own brief and to the full brief (#483). Anything but an array adds nothing.
 * A planned job whose reviewers include security, privacy or architecture (specLenses) has the "## Questions this spec answers" section in its full, design, spec and grill briefs, after the contracts section.
 * job.recurrence (decideRecurrence's record) adds the "## Earlier fixes of this bug" section after the atlas and notes pointers, when it is well formed and shows something.
 */
export function renderBrief(job: Job, lessons: readonly unknown[], cfg: Config = DEFAULT_CONFIG, charter: unknown = [], role: string | null = null, earlier: unknown = null, scope: unknown = null, atlas: unknown = false, notes: unknown = false, profile: unknown = false, guidelines: unknown = []): string {
  if (role != null && !BRIEF_ROLES.includes(role)) throw new Error(`Unknown brief role ${JSON.stringify(role)}: expected one of ${BRIEF_ROLES.join(', ')}`);
  // A plan is read only when it is a plain object: job.json holds one once the job is planned.
  const plan = isPlain(job.plan) ? job.plan : null;
  const lines = [`# Job brief: ${job.title}`, '', 'Generated by the factory from the intake decision and the factory\'s memory. Read it before anything else.', ''];
  // Lessons waiting for a check: in the full, spec and grill briefs once the job is planned (by intake or from a pre-scoped ticket), whoever they are for.
  const waiting: readonly unknown[] = plan && (!role || role === 'spec' || role === 'grill') ? waitingLessonsFor(job, lessons, cfg) : [];
  const listsWaiting = waiting.length ? ' It also lists every lesson waiting for a check, whoever it is for.' : '';
  if (role) lines.push(`This copy is for the ${AGENT_LABEL[role]}: only that stage's skills and the lessons for it and for everyone. The full brief is \`brief.md\`.${listsWaiting}`, '');
  if (plan) {
    const forcedBy = Array.isArray(plan.designTriggers) ? designTriggerText(plan.designTriggers) : '';
    const surfaces = Array.isArray(job.surfaces) ? job.surfaces.join(', ') : '';
    const stages = Array.isArray(plan.stages) ? plan.stages.join(' → ') : '';
    lines.push(`- **Kind of job:** ${job.type}`, `- **Risk:** ${job.risk} | **Cost of reversing the design:** ${job.pain} | **Touches:** ${surfaces || 'nothing flagged'}`, `- **Pipeline:** ${stages}`);
    if (forcedBy) lines.push(`- **Design forced by:** ${forcedBy}`);
    if (plan.acceptance === true) lines.push('- **Acceptance tests:** on. The design writes the new or changed interface as stubs and commits them; the acceptance agent writes one test per criterion into `acceptance/` in the job folder, from the spec and the interface; the builder fills in the stubs without changing them, and the gate runs those tests.');
    // String(), as Array.prototype.join reads an entry: null and undefined print nothing.
    lines.push('', '## How to approach this kind of job', '', String(plan.approach ?? ''), '');
    const listed = isPlain(plan.skills) ? Object.entries(plan.skills) : [];
    const skills = listed.flatMap(([agent, list]): [string, unknown[]][] => (Array.isArray(list) && (!role || (agent === role && list.length)) ? [[agent, list]] : []));
    if (skills.length) lines.push('## Skills that fit this job', '', 'Load the ones for your stage if your harness has them, in addition to the ones in your own instructions.', '', ...skills.map(([agent, list]) => `- **${agent}:** ${list.map((s) => `\`${s}\``).join(', ')}`), '');
  } else lines.push('This job has not been through intake yet.', '');
  lines.push(...charterLines(charter, cfg));
  lines.push(...guidelineLines(guidelines, role));
  if (plan && CONTRACT_ROLES.includes(role)) lines.push(...contractLines(contractsMode(cfg)));
  if (plan && LENS_ROLES.includes(role)) lines.push(...lensLines(job.reviewers));
  if (profile === true) lines.push(...PROFILE_POINTER);
  if (atlas === true) lines.push(...ATLAS_POINTER);
  if (notes === true && (!role || NOTE_ROLES.includes(role))) lines.push(...NOTES_POINTER);
  lines.push(...recurrenceLines(job.recurrence));
  const forRole = (l: unknown): boolean => isPlain(l) && Array.isArray(l.agents) && (l.agents.includes(role) || l.agents.includes('all'));
  const readable = (role ? lessons.filter(forRole) : lessons).filter((l) => !waiting.includes(l) && !isArchived(l, cfg));
  const picked = selectLessons(readable, { type: job.type, surfaces: job.surfaces }, cfg.memory.maxLessonsInBrief);
  lines.push('## Lessons from earlier jobs', '');
  if (!picked.length) lines.push(waiting.length ? 'None besides the ones waiting for a check below.' : 'None recorded yet that apply here.', '');
  else lines.push('Each of these is a mistake this factory already made on this codebase. Do not repeat it. Read the ones for your stage and the ones for everyone.', '', ...lessonLines(picked, role ? ['all', role] : LESSON_AGENTS));
  if (waiting.length) lines.push(...waitingLines(waiting, plan?.specCheck === true, cfg));
  // Per-round sections last: without them a brief is a byte prefix of the same brief with them, which helps prompt caching.
  if (!role || role === 'grill') lines.push(...earlierLines(earlier), ...scopeLines(scope));
  return lines.join('\n').trimEnd() + '\n';
}

/** Every brief file a job folder holds, in a fixed order: the full brief.md, then brief-<role>.md for each of BRIEF_ROLES. scope, atlas, notes, profile and guidelines as renderBrief. */
export function renderBriefs(job: Job, lessons: readonly unknown[], cfg: Config = DEFAULT_CONFIG, charter: unknown = [], earlier: unknown = null, scope: unknown = null, atlas: unknown = false, notes: unknown = false, profile: unknown = false, guidelines: unknown = []): Record<string, string> {
  const files: Record<string, string> = { 'brief.md': renderBrief(job, lessons, cfg, charter, null, earlier, scope, atlas, notes, profile, guidelines) };
  for (const role of BRIEF_ROLES) files[`brief-${role}.md`] = renderBrief(job, lessons, cfg, charter, role, earlier, scope, atlas, notes, profile, guidelines);
  return files;
}
