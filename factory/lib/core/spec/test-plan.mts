// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { fenced, sectionLines, specCriteria } from '../markdown.mts';
import type { FencedLine } from '../markdown.mts';
import { probe } from './probe.mts';
import type { CriteriaCheck } from './probe.mts';

// ---------------------------------------------------------------- Test plan (lesson L88)

// A criterion id, or a range of them (`AC1 to AC9`, `AC1-AC9`, `AC1–9`), as a Test plan line names it.
const PLAN_ID = /(?<![A-Za-z0-9])AC(\d+)([a-z]?)(?:\s*(?:-|–|—|to|through)\s*(?:AC)?(\d+)[a-z]?)?(?![A-Za-z0-9])/gi;

/** The criterion ids a `## Test plan` section names, alone or inside a range, upper-cased as specCriteria keys them. */
function testPlanIds(lines: readonly FencedLine[], criteria: readonly string[]): Set<string> {
  const named = new Set<string>();
  for (const { line } of lines) {
    for (const [, from, suffix, to] of line.matchAll(PLAN_ID)) {
      if (to === undefined) { named.add(`AC${from}${suffix}`.toUpperCase()); continue; }
      // A range names every criterion whose number lies in it, AC3a included in AC1 to AC9.
      for (const id of criteria) {
        const n = Number(/^AC(\d+)/i.exec(id)?.[1]);
        if (n >= Number(from) && n <= Number(to)) named.add(id);
      }
    }
  }
  return named;
}

/**
 * What stops this spec at spec-done for lesson L88: every acceptance criterion is named in the spec's `## Test plan`, so
 * each one has a test that proves it. Only a spec that has a Test plan section is checked; one without it passes here.
 * Pure; never throws.
 */
export function missingTestPlan(spec: unknown): CriteriaCheck {
  const criteria = typeof spec === 'string' ? [...specCriteria(spec).keys()] : [];
  const lines = typeof spec === 'string' ? sectionLines(fenced(spec), 'Test plan') : null;
  if (!criteria.length || !lines) return { criteria, problems: [] };
  const named = testPlanIds(lines, criteria);
  const missing = criteria.filter((id) => !named.has(id));
  return {
    criteria,
    problems: missing.map((id) => probe('test-plan-criterion-missing', `${id} is not named in the "## Test plan" section. Name the test that proves it, with an input that reaches each branch it names (lesson L88). A range such as AC1 to AC9 counts for each criterion in it.`)),
  };
}
