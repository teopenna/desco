// Part of factory/lib/core.mts, split by area: the commands area (#588), the last phases of the gate run on a
// worktree's HEAD (runGate in factory/cli/job/gate-run.mts): the gate file, the gate record and the round's evidence
// record once every check has run, and what the run gives back to the gate command and the base check. The phases
// before are in gate-run.mts. Callers import from core.mts.
import { changedPaths } from '../paths.mts';
import { checkPace, renderAttribution } from '../gate/index.mts';
import { citationBlobPaths, contradictedCitations, unbackedRunClaims } from '../spec/index.mts';
import { evidenceRecord } from '../evidence.mts';
import { summarizeTestOutput } from '../test-output.mts';
import { gateCheckSets, unattributedCommits } from './gate-run.mts';
import type { AttributedCommit, Attribution, RegressionVerdict, ScanResult } from '../gate/index.mts';
import type { Probe } from '../spec/index.mts';
import type { GateCheck } from '../types.mts';
import type { JobFileWrite } from './feedback.mts';
import type { GateCheckRun, GateChecksRan, GateSkipped } from './gate-checks.mts';
import type { GateCommandJob, GateDraft, GateNote, GateRules, GateScans, GateTestVerdict, GateView } from './gate-run.mts';

/** The regression check as the gate file and record read it (regressionCheck). */
export interface GateRegression {
  readonly decision: RegressionVerdict;
  readonly sections: readonly string[];
  readonly record: unknown;
  readonly files: readonly string[];
}

/** The gate record a gate run saves as job.lastGate. The last four are there only when their check ran or had rows. */
export interface GateRunRecord {
  round: number;
  stats: ScanResult['stats'];
  none: boolean;
  checks: GateCheck[];
  skipped: GateSkipped[];
  base: string;
  head: string;
  attribution: { checked: number; exempt: number; failed: number };
  regression?: unknown;
  mutation?: unknown;
  acceptance?: unknown;
  criterionTests?: unknown;
}

/** Everything the gate file, the record and the evidence record are made of. */
export interface GateFileInput {
  readonly title: string;
  readonly intro: string;
  /** The base sha the gate checked against, and the commit it gated. */
  readonly baseSha: string;
  readonly gated: string;
  readonly scans: GateScans;
  readonly ran: GateChecksRan | null;
  readonly regression: GateRegression | null;
  readonly rules: GateRules;
  readonly acceptance: GateTestVerdict | null;
  readonly mutation: GateTestVerdict | null;
  readonly attribution: Attribution;
  readonly note: GateNote;
  readonly view: GateView;
}

/** The gate file to write, then the evidence record, then (only when the checks ran) the cited files to read for the citation check. */
export interface GateFile {
  readonly pass: boolean;
  readonly problems: readonly string[];
  readonly file: string;
  readonly record: GateRunRecord;
  readonly evidence: JobFileWrite;
  readonly unattributed: readonly AttributedCommit[];
  readonly citationPaths: readonly string[] | null;
}

/** A check in the gate record: its run, its test counts, what its per-test results held, its pace, and whether it was reused. */
function checkRecord(r: GateCheckRun): GateCheck & { readonly [field: string]: unknown } {
  const summary = summarizeTestOutput(r.out);
  const tests = summary ? (({ failing, ...counts }) => counts)(summary) : null;
  // What the per-test results held, as counts: the tests themselves stay in memory for this gate run only.
  const perTest = r.perTest.tests ? { perTest: { source: r.perTest.source, ...r.perTest.counts } } : {};
  // A check with a usable baseline keeps it in the record, and whether this run was slow against it.
  const { state, baselineMs } = checkPace(r);
  const pace = state === 'slow' || state === 'within' ? { baselineMs, slow: state === 'slow' } : {};
  return { name: r.name, cmd: r.cmd, set: r.set, pass: r.pass, code: r.code, ms: r.ms, tests, ...perTest, ...pace, ...('reused' in r && r.reused === true && { reused: true }) };
}

/**
 * Decides the gate file once every check has run: the attribution check's section and problem last, PASS when no
 * problem is left, the head naming the base and the gated commit, then "Must fix" and every section; the gate record
 * saved as job.lastGate, and the round's evidence record, built from the gate's own facts and never from what the
 * builder wrote.
 */
export function decideGateFile(job: GateCommandJob, draft: GateDraft, input: GateFileInput): GateFile {
  const problems = [...draft.problems];
  const sections = [...draft.sections];
  const { scans, ran, regression, baseSha, gated } = input;
  const sets = gateCheckSets(ran);
  const unattributed = unattributedCommits(input.attribution);
  sections.push(renderAttribution(input.attribution));
  if (unattributed.length) problems.push(`Commits on ${job.branch} do not carry this job's Factory-Job and Factory-Stage trailers (listed under "Commit attribution"). Add them as the builder instructions say: \`git commit --amend\` or \`git rebase --exec\` with \`--trailer\`, over your own commits only.`);
  const pass = problems.length === 0;
  const { stats } = scans.scan;
  const head = `# ${input.title}, round ${job.round}: ${pass ? 'PASS' : 'FAIL'}\n\n${input.intro}Checked against ${job.baseRef} at ${baseSha.slice(0, 7)}.\n\nGated commit: ${gated}.\n\nDiff: ${stats.files} files, +${stats.added} -${stats.removed}.`;
  const file = [head, pass ? '' : `## Must fix\n\n${problems.map((p) => `- ${p}`).join('\n')}`, ...sections].filter(Boolean).join('\n\n');
  const checks = [...sets.main.results, ...sets.own.results];
  const { criteria } = input.rules;
  const record: GateRunRecord = {
    round: job.round, stats, none: sets.main.none, checks: checks.map(checkRecord), skipped: ran ? [...ran.skipped] : [], base: baseSha, head: gated,
    attribution: { checked: input.attribution.checked, exempt: input.attribution.exempt.length, failed: unattributed.length },
    ...(regression?.record ? { regression: regression.record } : {}),
    ...(input.mutation?.record ? { mutation: input.mutation.record } : {}),
    ...(input.acceptance?.record ? { acceptance: input.acceptance.record } : {}),
    ...(criteria?.rows.length ? { criterionTests: { mode: criteria.mode, readable: criteria.readable, statuses: Object.fromEntries(criteria.rows.map((r) => [r.id, r.status])) } } : {}),
  };
  const byTest = regression?.decision.byTest?.judged ? regression.decision.byTest : null;
  const regressionFacts = regression?.record ? { rule: regression.decision.rule, reproduced: byTest?.reproduced ?? [], missing: byTest?.missing ?? [] } : null;
  const proof = evidenceRecord({ round: job.round, head: gated, base: baseSha, rows: input.note.evidence.rows, criteria, checks, regression: regressionFacts });
  return {
    pass,
    problems,
    file,
    record,
    evidence: { name: `evidence-${job.round}.json`, content: `${JSON.stringify(proof, null, 2)}\n` },
    unattributed,
    // The citation check judges the build note only in a gate that reached its checks.
    citationPaths: ran ? citationBlobPaths(citedNote(input.note, input.view)) : null,
  };
}

/** The build note as the citation checks read it: its text ('' when missing) and the tracked files. */
const citedNote = (note: GateNote, view: GateView) => ({ document: 'build-note', text: note.noteText ?? '', files: view.tracked });

/** What a gate run gives its caller: whether it passed, its problems and record, and what the gate command and the base check read of it. */
export interface GateRunResult {
  readonly pass: boolean;
  readonly problems: readonly string[];
  readonly record: GateRunRecord;
  readonly specProblem: Probe | null;
  readonly files: string[];
  readonly failure: GateFailureFacts;
  readonly runClaims: ReturnType<typeof unbackedRunClaims>;
  readonly citations: ReturnType<typeof contradictedCitations>;
}

/** What made a gate run fail, as failureSignature reads it for the stall brake. */
export interface GateFailureFacts {
  readonly roots: string[];
  readonly dirty: string[];
  readonly noCommits: boolean;
  readonly conflict: { readonly base: string; readonly files: never[] } | null;
  readonly prProblems: string[];
  readonly evidence: unknown[];
  readonly findings: object[];
  readonly jobConfigError: string | null;
  readonly checks: GateCheckRun[];
  readonly attribution: string[];
  readonly regression: { readonly rule: string; readonly files: readonly string[] } | null;
}

/** What the gate run's result is made of, beside the gate file: where the gate ran (for the stall brake to strip), and the cited files read. */
export interface GateRunResultInput {
  readonly roots: readonly string[];
  /** git status --porcelain's lines, [] for a clean worktree. */
  readonly dirtyLines: readonly string[];
  readonly ahead: number;
  readonly mergeTreeCode: number | null;
  readonly pr: string | null;
  /** The cited files' text at the gated commit, null when the citation check did not run. */
  readonly blobs: Readonly<Record<string, string>> | null;
}

/**
 * Decides what the gate run gives back: the build note's run claims judged against this run's checks (none when it
 * stopped before them), its citations judged against the diff and the cited files, the changed paths, and what made
 * the gate fail, for the stall brake: the full check output, and no local path from the gate file.
 */
export function decideGateRunResult(input: GateFileInput & { readonly gate: GateFile } & GateRunResultInput): GateRunResult {
  const { gate, scans, ran, regression, note, view } = input;
  const sets = gateCheckSets(ran);
  const runClaims = unbackedRunClaims({ document: 'build-note', text: note.noteText, checks: ran ? gate.record.checks : null });
  const citations = input.blobs ? contradictedCitations({ ...citedNote(note, view), changed: changedPaths(view.nameStatus), blobs: input.blobs }) : [];
  const set = (name: string) => (f: object) => ({ ...f, set: name });
  const failure: GateFailureFacts = {
    roots: [...input.roots], dirty: [...input.dirtyLines], noCommits: !input.ahead, conflict: input.mergeTreeCode === 1 ? { base: input.baseSha, files: [] } : null,
    prProblems: input.pr === null ? ['pr.md is missing'] : [...scans.prProblems], evidence: [...note.evidence.problems, ...input.rules.criteriaBlocking],
    findings: [...scans.scan.findings.map(set('main')), ...scans.contracts.findings.map(set('main')), ...scans.strictness.findings.map(set('main')), ...scans.own.findings.map(set('job'))],
    jobConfigError: scans.own.error || null, checks: [...sets.main.results, ...sets.own.results], attribution: gate.unattributed.map((c) => c.sha),
    regression: regression ? { rule: regression.decision.rule, files: regression.files } : null,
  };
  return { pass: gate.pass, problems: gate.problems, record: gate.record, specProblem: note.specProblem, files: changedPaths(view.nameStatus), failure, runClaims, citations };
}
