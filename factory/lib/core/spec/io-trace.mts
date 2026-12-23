// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { INDENTED, INVISIBLE, SETEXT, fenced, isHeading } from '../markdown.mts';
import { commentedLines } from '../tables.mts';
import type { CommentableLine } from '../tables.mts';
import { anchorHits, specAnchors, traceAnchorList } from './anchors.mts';
import { leadWith, probe } from './probe.mts';
import type { AnchorCheck, Probe } from './probe.mts';

// ---------------------------------------------------------------- I/O trace (lesson L14)

// A numbered step whose text does not start with a fence opener, and a line that ends the section (with SETEXT).
const ITEM = /^ {0,3}\d{1,9}[.)][ \t]+(?!\x60{3}|~{3})\S/;
const END_HEADING = /^ {0,3}#{1,2}(?:[ \t]|$)/;
const TRACE_FORMAT = 'See "I/O trace" in .claude/agents/factory-spec.md.';

/** One numbered step of the `## I/O trace` section: its number as written, its line's 0-based index, and its lines. */
export interface IoTraceStep {
  number: string;
  line: number;
  lines: string[];
}

/**
 * The steps of the spec's first `## I/O trace` section, as missingIoTrace and contextPack read them: null without the
 * section, else `[{ number, line, lines }]`, number the digits as written, line the 0-based index of the step line,
 * lines the step's lines outside fences and comments.
 */
export function ioTraceSteps(text: unknown): IoTraceStep[] | null {
  // Any-indent fences, as parseGrill reads; a commented line reads as fenced, except when deciding where the section ends.
  const raw: CommentableLine[] = commentedLines(fenced(typeof text === 'string' ? text.replace(INVISIBLE, '') : '', true));
  const lines = raw.map((l) => (l.commented ? { ...l, inFence: true, opens: false } : l));
  const start = lines.findIndex((l) => isHeading(l, 'I/O trace'));
  if (start < 0) return null;
  // Fails closed: any line CommonMark could read as a level 1 or 2 heading ends the section, a comment on it or not.
  const end = raw.findIndex((l, i) => i > start && !l.inFence && (END_HEADING.test(l.line) || SETEXT.test(l.line)));
  const steps: IoTraceStep[] = [];
  let inItem = false;
  for (let i = start + 1; i < (end < 0 ? lines.length : end); i++) {
    const l = lines[i];
    if (!l) break;
    const item = !l.inFence && ITEM.test(l.line);
    // ITEM starts with digits.
    if (item) steps.push({ number: /\d+/.exec(l.line)?.[0] ?? '', line: i, lines: [] });
    // grillItems' continuation rule; only lines outside a fence and a comment add their text.
    inItem = item || (inItem && (l.inFence ? !l.opens || INDENTED.test(l.line) : !l.line.trim() || INDENTED.test(l.line)));
    // inItem holds only once a step has been pushed.
    if (inItem && !l.inFence) steps.at(-1)?.lines.push(l.line);
  }
  return steps;
}

/**
 * What stops this spec at spec-done for lesson L14: nothing when no trace anchor (cfg.probes.traceAnchors) fires.
 * A trace anchor fires when the spec names it outside Self-check; the Plan caller rule does not apply.
 */
export function missingIoTrace(spec: unknown, cfg: unknown = DEFAULT_CONFIG): AnchorCheck {
  const text = typeof spec === 'string' ? spec.replace(INVISIBLE, '') : '';
  const anchors = specAnchors(text, traceAnchorList(cfg));
  if (!anchors.length) return { anchors, problems: [] };
  const steps = ioTraceSteps(text);
  const traced = new Set<string>();
  for (const line of (steps || []).flatMap((s) => s.lines)) for (const [, a] of anchorHits(line, anchors)) traced.add(a);
  const numbered = Boolean(steps?.length);
  const problems: Probe[] = !steps ? [probe('trace-missing', `Add a "## I/O trace" section: a numbered list, one step per call of the current flow. ${TRACE_FORMAT}`)]
    : numbered ? [] : [probe('trace-not-numbered', `The "## I/O trace" section has no numbered step. Start each step with a number and a full stop, such as "1. ", at the start of a line, outside any code block or comment. ${TRACE_FORMAT}`)];
  for (const a of anchors) {
    if (!traced.has(a)) problems.push(probe('trace-anchor-missing', `No numbered step of the "## I/O trace" section names \`${a}\`. Add one saying what it reads and writes, what its failure throws, who catches it, and the stage and waitingFor it leaves.`));
  }
  leadWith(problems, `Lesson L14: the spec names ${anchors.join(', ')}, which are steps of the job.mjs merge and gate flow.`);
  return { anchors, problems };
}
