// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// Which configured skills are missing, and the command that installs them.
// Callers import from core.mts, not from here.
/** One source of skills and the skills it provides. */
export interface SkillSource {
  source: string;
  skills: string[];
}

/** Which configured skills are not installed, grouped by the source that provides them. */
export function missingSkills(sources: readonly { source: string; skills: readonly string[] }[], present: Iterable<string>): SkillSource[] {
  const have = new Set(present);
  return sources
    .map((s) => ({ source: s.source, skills: s.skills.filter((n) => !have.has(n)) }))
    .filter((s) => s.skills.length);
}

const SAFE_SOURCE = /^[A-Za-z0-9._@:/-]+$/;
const SAFE_SKILL = /^[A-Za-z0-9._-]+$/;

/** The shell command that installs skills into the project, where every harness and teammate finds them. */
export function installCommand(installer: string, source: string, skills: readonly string[]): string {
  if (!SAFE_SOURCE.test(source)) throw new Error(`Unsafe skill source: ${source}`);
  for (const s of skills) if (!SAFE_SKILL.test(s)) throw new Error(`Unsafe skill name: ${s}`);
  return `${installer} ${source} --skill ${skills.join(' ')} -a claude-code --copy -y`;
}
