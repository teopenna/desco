// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { dig, isPlain, stringList } from '../values.mts';
import { fenced } from '../markdown.mts';
import { parseGrill } from '../grill-file.mts';
import { probe } from './probe.mts';
import type { Probe, ProbeCheck } from './probe.mts';
import { isSeparator, sectionUnits } from './spec-pins.mts';

// ---------------------------------------------------------------- claims about another tool (lesson L68)

const TOOL_CLAIM_SECTIONS = ['acceptance criteria', 'decisions that are hard to reverse', 'assumptions'];
const TOOL_PROBES = 'tool probes';
// The verbs of a claim about what a tool does with an input. Not after a hyphen, so `git rev-parse` is no claim.
const TOOL_VERB = '(?<![-\\w])(?:accepts?|rejects?|parses?|renders?|treats?)(?![-\\w])';
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The tool names of cfg.probes.tools, lower-cased and each once; the default list when the setting is missing. */
export function toolProbeNames(cfg: unknown = DEFAULT_CONFIG): string[] {
  try {
    const probes = dig(cfg, 'probes');
    const raw = isPlain(probes) && Object.hasOwn(probes, 'tools') ? probes.tools : DEFAULT_CONFIG.probes.tools;
    return [...new Set(stringList(raw).map((t) => t.trim().toLowerCase()).filter(Boolean))];
  } catch {
    return [];
  }
}

/**
 * What stops a spec for lesson L68: a criterion, a "## Decisions that are hard to reverse" row or an Assumption that
 * claims how another tool treats an input ("mermaid accepts ...", "GitHub renders ...": a name from probes.tools, then
 * accepts, rejects, parses, renders or treats within the same sentence, outside code spans) needs a row in a
 * "## Tool probes" table that names the tool and holds the command that was run in a code span, and its output in a
 * second code span or the words "no answer" (the tool could not be run, so the spec check asks a person). One problem
 * per tool, rule `tool-claim-unrun`. Requires: nothing. Ensures: never throws; `[]` problems for a spec without claims.
 */
export function missingToolProbes(spec: unknown, cfg: unknown = DEFAULT_CONFIG): ProbeCheck {
  try {
    if (typeof spec !== 'string') return { problems: [] };
    const tools = toolProbeNames(cfg);
    if (!tools.length) return { problems: [] };
    const lines = fenced(spec, true);
    const claimText = TOOL_CLAIM_SECTIONS.flatMap((s) => sectionUnits(lines, s)).map((u) => u.text.replace(/`[^`\n]*`/g, ' ')).join('\n');
    const rows = sectionUnits(lines, TOOL_PROBES).filter((u) => u.text.trimStart().startsWith('|') && !isSeparator(u.text));
    const probed = (tool: string): boolean => rows.slice(1).some((r) => {
      const spans = r.text.match(/`[^`\n]+`/g) ?? [];
      return r.text.toLowerCase().includes(tool) && spans.length >= 1 && (spans.length >= 2 || /\bno answer\b/i.test(r.text));
    });
    const problems: Probe[] = [];
    for (const tool of tools) {
      const claim = new RegExp(`(?<![\\w-])${escapeRe(tool)}(?![\\w-])[^.\\n|]{0,50}?${TOOL_VERB}`, 'i').exec(claimText);
      if (!claim || probed(tool)) continue;
      problems.push(probe('tool-claim-unrun', `Lesson L68: the spec claims how ${tool} treats an input ("${claim[0].replace(/\s+/g, ' ').trim().slice(0, 70)}") without running it. Run the real tool on each input the claim covers and add a row to a "## Tool probes" table (| Tool | Command | Output |) naming ${tool}, with the command in a code span and its output in another; if it cannot be run, write "no answer" in the Output cell so the spec check asks a person.`));
    }
    return { problems };
  } catch {
    return { problems: [] };
  }
}

// A research note id (factory/memory/notes.json) or an http(s) source, as a spec check cites what answers a probe.
const NOTE_ID = /(?<![\w-])N([1-9]\d*)(?![\w-])/g;
const SOURCE_URL = /\bhttps?:\/\/[^\s)`<>|]+/i;

/**
 * What keeps job.mjs grill from accepting a spec check that let a "## Tool probes" row of spec.md whose Output says
 * `no answer` pass with nobody asked (#508, lesson L68). For each such row's tool, grill-<n>.md needs a question under
 * "## Questions for a human" whose Needs a human marker is yes and that names the tool, or a line under
 * "## Claims checked" that names the tool and cites what answers it: a research note id (`N<n>`, one of `noteIds`
 * when that is a list) or an http(s) source. One problem per tool, rule `tool-probe-unanswered`; messages name the
 * file by `file` only. Pure; never throws; [] when the spec has no such row.
 * arg: { spec, text, file, noteIds }
 */
export function unansweredToolProbes(arg: unknown): Probe[] {
  try {
    if (!isPlain(arg) || typeof arg.spec !== 'string') return [];
    const file = typeof arg.file === 'string' ? arg.file : 'the spec check file';
    const text = typeof arg.text === 'string' ? arg.text : '';
    const known = Array.isArray(arg.noteIds) ? new Set(arg.noteIds.filter((id: unknown): id is string => typeof id === 'string')) : null;
    const rows = sectionUnits(fenced(arg.spec, true), TOOL_PROBES).filter((u) => u.text.trimStart().startsWith('|') && !isSeparator(u.text)).slice(1);
    const tools: string[] = [];
    for (const r of rows) {
      // The first cell names the tool and the last holds the output; a pipe inside the command only adds cells between.
      const cells = r.text.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      // At least three cells, so the first and the last are there.
      if (cells.length < 3 || !/\bno answer\b/i.test(cells[cells.length - 1] ?? '')) continue;
      const tool = (cells[0] ?? '').replace(/[`*]/g, '').trim().toLowerCase();
      if (tool && !tools.includes(tool)) tools.push(tool);
    }
    if (!tools.length) return [];
    const names = (s: string, tool: string): boolean => new RegExp(`(?<![\\w-])${escapeRe(tool)}(?![\\w-])`, 'i').test(s);
    const asked = parseGrill(text).items.filter((i) => i.section === 'question' && i.needsHuman === true);
    const claims = sectionUnits(fenced(text, true), 'claims checked').map((u) => u.text);
    const cites = (line: string): boolean => SOURCE_URL.test(line) || [...line.matchAll(NOTE_ID)].some((m) => !known || known.has(`N${m[1]}`));
    return tools.filter((tool) => !asked.some((i) => names(i.quote, tool)) && !claims.some((c) => names(c, tool) && cites(c)))
      .map((tool) => probe('tool-probe-unanswered', `Lesson L68: the "## Tool probes" row of spec.md for ${tool} says no answer, and ${file} neither asks a person about it nor names what answers it. Put the row's command in one question under "## Questions for a human" with **Needs a human:** yes, or, when a research note or a source settles the claim, add a line under "## Claims checked" that names ${tool} and that note's id (N<n>) or the source's URL.`));
  } catch {
    return [];
  }
}
