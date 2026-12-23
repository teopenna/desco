// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { fenced, spanRanges } from '../markdown.mts';
import { probe } from './probe.mts';
import type { Probe, ProbeCheck } from './probe.mts';


// ---------------------------------------------------------------- budget basis (lesson L3) and closed spans (lesson L37)

const BUDGET_WORDS = /\b(?:maxDiffLines|diff budget|line budget)\b/i;
const IGNORE_PATHS = /\b(?:slop\.)?ignorePaths\b/;
// Words that leave files out of a count. A line that also names slop.generated states the real basis, and passes.
const LEAVES_OUT = /\b(?:do(?:es)? not count|do(?:es)?n['’]t count|not count(?:ed|ing)|left out|leaves? out|excluded?|minus)\b/i;

/**
 * What stops a spec for lesson L3: a line outside code blocks that names the diff budget and slop.ignorePaths, says files
 * are left out of a count, and does not name slop.generated. The budget counts every changed file except slop.generated
 * paths; ignorePaths only exempts files from slop rules.
 * Pure; never throws.
 */
export function missingBudgetBasis(spec: unknown): ProbeCheck {
  if (typeof spec !== 'string') return { problems: [] };
  const lines = fenced(spec, true);
  const problems = lines.flatMap((l, i) => (!l.inFence && IGNORE_PATHS.test(l.line) && BUDGET_WORDS.test(l.line) && LEAVES_OUT.test(l.line) && !/\bgenerated\b/.test(l.line)
    ? [probe('budget-basis', `Line ${i + 1} counts the diff budget with slop.ignorePaths: the diff budget counts every changed file except slop.generated paths; slop.ignorePaths only exempts files from slop rules. Count the budget as scanDiff does.`)]
    : []));
  return { problems };
}

/**
 * What stops a spec for lesson L37: a criterion line (`- [ ] AC<n>`) with a backtick run that no run of the same length
 * closes on that line, paired as spanRanges pairs them. A tool call can decode a backslash-n to a real line break and
 * split a code literal across two lines. Pure; never throws.
 */
export function missingClosedSpans(spec: unknown): ProbeCheck {
  if (typeof spec !== 'string') return { problems: [] };
  const problems: Probe[] = [];
  spec.split(/\r?\n/).forEach((text, i) => {
    const id = /^\s*[-*] \[[ xX]\] (AC\d+)\b/.exec(text)?.[1];
    if (!id) return;
    // A run inside a span (a single backtick within a double-backtick span) is text, not an opener.
    const spans = spanRanges(text);
    const loose = [...text.matchAll(/`+/g)].some((m) => !spans.some((s) => m.index >= s.at && m.index < s.end));
    if (loose) problems.push(probe('criterion-span-unclosed', `${id} (line ${i + 1}) opens a code span it does not close on the same line: a literal line break may have split it. Keep each code span on one line; write a line break inside code as \\n.`));
  });
  return { problems };
}
