// Part of factory/lib/core.mts, split by area: the commands area (#588), what the gate run on a worktree's HEAD
// decides (runGate in factory/cli/job/gate-run.mts, which the gate command and the base check call): which files it
// reads, what the scans before the checks find, whether the checks run, the gate file, the gate record and what the
// run gives back. The run gathers facts between phases (git, the job folder, the checks), so the decisions come in
// phases, each taking the draft of the gate file the phase before left: its problems and its sections, in order. The
// checks themselves are in gate-checks.mts, the gate file and what the run gives back in gate-file.mts; the policy is the core's (scanDiff, contractFindings, strictnessFindings,
// duplicateFindings, criterionEvidence, evidenceRecord). Callers import from core.mts.
import { changedPaths } from '../paths.mts';
import { isDependencyManifest } from '../manifests.mts';
import { isBlocking, renderFindings, scanDiff } from '../gate/index.mts';
import { contractFindings, contractSourcePaths, contractTestPaths, renderContracts } from '../contracts/index.mts';
import { renderStrictness, strictSettingsPaths, strictnessFindings } from '../strictness.mts';
import { duplicateFindings, duplicationApplies, duplicationSourcePaths, renderDuplicates } from '../duplication.mts';
import { combineRuleSets, jobOnlyFindings, jobRules } from '../routing/index.mts';
import { PR_SECTIONS, validatePrDescription } from '../text/index.mts';
import { renderEvidence } from '../grill/index.mts';
import { specCriteria } from '../markdown.mts';
import { testImpactFiles } from '../spec/index.mts';
import { criterionEvidence, renderCriterionEvidence } from '../evidence.mts';
import { dig, isPlain } from '../values.mts';
import type { Config, SlopConfig } from '../config-types.mts';
import type { AttributedCommit, Attribution, Finding, ScanResult } from '../gate/index.mts';
import type { ContractResult } from '../contracts/index.mts';
import type { StrictnessResult } from '../strictness.mts';
import type { BranchCheck } from '../routing/index.mts';
import type { BuildNoteCheck } from '../grill/index.mts';
import type { Probe } from '../spec/index.mts';
import type { CriterionEvidence } from '../evidence.mts';
import type { CommandJob } from './feedback.mts';
import type { GateCheckRun, GateChecksRan } from './gate-checks.mts';

// The gate's problem line when a function-contract finding blocks (#446).
const CONTRACT_PROBLEM = 'Exported functions or classes were added or changed without a valid contract block, or a contract tag names no criterion of spec.md (listed under "Function contracts"). Add the block the function-contracts skill describes; do not remove the export or the tag to get past the check.';
// The gate's problem line when a strict-compiler finding blocks.
const EVIDENCE_PROBLEM = 'An acceptance criterion is proved by a test that did not run and pass in the gate\'s checks, or by a test file with no test name quoted (listed under "Acceptance criteria tests"). Make each quoted test run and pass, and quote each test\'s name exactly as its file writes it.';
const DUPLICATION_PROBLEM = 'The diff copies code that already exists in the repository (listed under "Duplicated code"). Reuse the existing code, or move what both places need into one shared function, instead of copying it. A human who must keep a copy sets duplication.mode to flag or off in factory.config.json.';
const STRICT_PROBLEM = 'The changed TypeScript, C# or Python code is compiled or type-checked with safety checks off, or no check runs the checker (listed under "Compiler strictness"). Turn the settings on and fix what the checker then reports, or add a check that runs it. Do not weaken a setting; a human who must keep them off sets strictCompiler to flag or off in factory.config.json.';

/** A job as the gate run reads it: a CommandJob with the ref its branch merges into. */
export type GateCommandJob = CommandJob & { readonly baseRef: string };

/** The gate file as a phase leaves it: its "Must fix" problems and its sections, each in the order they were found. */
export interface GateDraft {
  readonly problems: readonly string[];
  readonly sections: readonly string[];
}

/** The branch's diff against its base, its --name-status diff and its tracked files (branchView). */
export interface GateView {
  readonly diff: string;
  readonly nameStatus: string;
  readonly tracked: readonly string[];
}

/** A check to run as main's config lists it (resolveChecks): its name, its command, and its optional settings. */
export interface GateCheckSpec {
  readonly name?: string;
  readonly cmd: string;
  readonly results?: unknown;
  readonly baselineMs?: unknown;
}

/** What the gate reads at the gated commit beside the view: each list a path list, in the order it reads them. */
export interface GateReads {
  /** The changed dependency manifests, read with git show for scanDiff's dependency rules. */
  readonly manifests: readonly string[];
  /** The changed source files and test files the function-contract check reads. */
  readonly contractSources: readonly string[];
  readonly contractTests: readonly string[];
  /** The compiler settings files the strictness check reads. */
  readonly strictSettings: readonly string[];
  /** The tracked source files the duplication check reads; null when it does not run (a dirty worktree, or no added source). */
  readonly duplication: readonly string[] | null;
}

/**
 * Decides which files the gate reads for its scans: the changed manifests, the contract and strictness inputs, and,
 * only for a clean worktree whose diff adds to a source file, the tracked sources the duplication check compares.
 */
export function decideGateReads(view: GateView, input: { readonly dirty: string; readonly cfg: Config }): GateReads {
  const { diff, nameStatus, tracked } = view;
  const { cfg } = input;
  return {
    manifests: changedPaths(nameStatus).filter((p) => isDependencyManifest(p)),
    contractSources: contractSourcePaths(diff, cfg),
    contractTests: contractTestPaths(diff, cfg),
    strictSettings: strictSettingsPaths(diff, tracked, cfg),
    // Read only when the diff adds to a source file and the worktree is clean (a dirty one is already a problem, and would not be the gated commit).
    duplication: !input.dirty && duplicationApplies(diff, cfg) ? duplicationSourcePaths(tracked, cfg) : null,
  };
}

/** The build note check as noteEvidence gives it: the note's name and text, spec.md's text, the spec problem and the evidence. */
export interface GateNote {
  readonly note: string;
  readonly noteText: string | null;
  readonly spec: string | null;
  readonly specProblem: Probe | null;
  readonly evidence: BuildNoteCheck;
}

/** What the scans before the checks read, gathered in this order. */
export interface GateScanInput {
  /** The sections the caller puts first. */
  readonly first: readonly string[];
  /** git status --porcelain in the worktree, and its last 30 lines (tail). */
  readonly dirty: string;
  readonly dirtyTail: string;
  /** How many commits the branch has past its base. */
  readonly ahead: number;
  /** git merge-tree --write-tree's exit code: 1 when the branch conflicts with its base. */
  readonly mergeTreeCode: number | null;
  readonly view: GateView;
  /** spec.md's text as testImpactFiles reads it, null when the job folder has none. */
  readonly specText: string | null;
  /** Each changed manifest's text at the gated commit. */
  readonly manifests: Readonly<Record<string, string>>;
  /** The branch's own factory.config.json (readConfigAt). */
  readonly branch: { readonly cfg: unknown; readonly error: string | null };
  /** Main's checks as they will run (resolveChecks). */
  readonly mainChecks: readonly GateCheckSpec[];
  /** pr.md's text, null when the job folder has none. */
  readonly pr: string | null;
  /** The job folder, named in the gate file. */
  readonly dir: string;
  readonly note: GateNote;
  /** The files decideGateReads named, read at the gated commit (citedBlobs) or from the worktree (the duplication sources). */
  readonly contractSources: Readonly<Record<string, string>>;
  readonly contractTests: Readonly<Record<string, string>>;
  readonly strictFiles: Readonly<Record<string, string>>;
  readonly duplication: Readonly<Record<string, string>> | null;
  readonly cfg: Config;
}

/** What the scans found, and whether the checks run: they run only when nothing before them is a problem. */
export interface GateScans {
  readonly draft: GateDraft;
  readonly next: 'checks' | 'no-checks';
  readonly scan: ScanResult;
  /** The branch's own rules: its checks, the findings of its slop rules main's scan did not report, and why its config cannot be used. */
  readonly own: { readonly checks: readonly BranchCheck[]; readonly findings: readonly Finding[]; readonly error: string | null };
  readonly contracts: ContractResult;
  readonly strictness: StrictnessResult;
  readonly prProblems: readonly string[];
}

/** jobRules' slop: main's slop block with the branch's own laid over it, which jobRules has read and checked. */
function isSlopConfig(x: unknown): x is SlopConfig {
  return isPlain(x);
}

/**
 * Decides what the gate finds before its checks: a dirty worktree, no commits, a conflict with the base, the slop and
 * secrets scan (main's rules, then the branch's own), the pull request description, the build note, the function
 * contracts, the compiler strictness and the duplicated code, each a problem and a section in this order. The checks
 * run only when none of them is a problem.
 */
export function decideGateScans(job: GateCommandJob, input: GateScanInput): GateScans {
  const { diff, nameStatus, tracked } = input.view;
  const { cfg, branch, mainChecks, dir } = input;
  const problems: string[] = [];
  const sections: string[] = [...input.first];
  if (input.dirty) problems.push(`Uncommitted changes in the worktree. Commit everything:\n\`\`\`\n${input.dirtyTail}\n\`\`\``);
  if (!input.ahead) problems.push(`No commits on ${job.branch}. Nothing was built.`);
  if (input.mergeTreeCode === 1) problems.push(`The branch conflicts with ${job.baseRef}. Merge ${job.baseRef} into the branch and resolve the conflicts.`);
  // The test files the spec lets the build change (#486); null without a spec, which leaves unlisted-test-edit silent.
  const testsThatChange = input.specText !== null ? testImpactFiles(input.specText) : null;
  const deps = { tracked, manifests: input.manifests, testsThatChange };
  const scan = scanDiff(diff, nameStatus, cfg, deps);
  if (scan.blocking) problems.push('The slop and secrets scan found blocking problems (listed below). Fix the cause; do not suppress checks, skip tests, or commit credentials.');
  // The job's own rules: `checks` and `slop` from the branch's config, on top of main's (jobRules).
  const own = jobRules(cfg, branch.cfg, mainChecks);
  const ownError = branch.error || own.error;
  const ownFindings = own.slop && isSlopConfig(own.slop) ? jobOnlyFindings(scan.findings, scanDiff(diff, nameStatus, { ...cfg, slop: own.slop }, deps).findings) : [];
  sections.push(...renderFindings({ main: scan.findings, job: ownFindings }));

  const prProblems = input.pr === null ? [`pr.md is missing from ${dir}.`] : validatePrDescription(input.pr);
  if (prProblems.length) {
    problems.push('The pull request description (pr.md in the job folder) is missing or not in the required format. Fix what is listed below.');
    sections.push(`## Pull request description\n\nRequired headings, in this order: ${PR_SECTIONS.join(', ')}.\n\n${prProblems.map((p) => `- ${p}`).join('\n')}`);
  }

  const { note, spec, specProblem, evidence } = input.note;
  sections.push(renderEvidence(evidence, job.round));
  if (specProblem) problems.push(specProblem.message);
  else if (evidence.problems.length) problems.push(`The build note (${note} in ${dir}) does not prove every acceptance criterion. Fix what is listed under "Acceptance criteria evidence".`);

  // Function contracts (#446), under main's config only: tags are judged only against a spec whose criteria could be read.
  const contracts = contractFindings({ diff, sources: input.contractSources, tests: input.contractTests, criteria: specProblem ? null : new Set(specCriteria(spec).keys()), cfg });
  const contractSection = renderContracts(contracts);
  if (contractSection) sections.push(contractSection);
  if (contracts.findings.some(isBlocking)) problems.push(CONTRACT_PROBLEM);

  // Strict compiler settings, under main's config: the settings files at the gated commit, and the checks that will run.
  const branchChecksSet = dig(branch.cfg, 'checks');
  const branchChecks: unknown[] = Array.isArray(branchChecksSet) ? branchChecksSet : [];
  const strictness = strictnessFindings({ diff, files: input.strictFiles, checks: [...mainChecks, ...branchChecks], cfg });
  const strictSection = renderStrictness(strictness);
  if (strictSection) sections.push(strictSection);
  if (strictness.findings.some(isBlocking)) problems.push(STRICT_PROBLEM);

  // Duplicated code (#504), under main's config: added runs that repeat a tracked source file, read only when decideGateReads named them.
  if (input.duplication) {
    const duplicates = duplicateFindings({ diff, files: input.duplication, cfg });
    const dupSection = renderDuplicates(duplicates);
    if (dupSection) sections.push(dupSection);
    if (duplicates.findings.some(isBlocking)) problems.push(DUPLICATION_PROBLEM);
  }
  return {
    draft: { problems, sections },
    // true also when no check is configured: the gate then runs none, and shows it.
    next: problems.length ? 'no-checks' : 'checks',
    scan,
    own: { checks: own.checks, findings: ownFindings, error: ownError },
    contracts,
    strictness,
    prProblems,
  };
}

/** The checks as the rules after them read them: main's and the branch's, run or not (both empty and passing when the checks did not run). */
export function gateCheckSets(ran: GateChecksRan | null): { main: { results: readonly GateCheckRun[]; pass: boolean; none: boolean }; own: { results: readonly GateCheckRun[]; pass: boolean } } {
  return ran ? { main: ran.checks, own: ran.ownChecks } : { main: { results: [], pass: true, none: false }, own: { results: [], pass: true } };
}

/** What the rules after the checks give: the draft, the criterion tests, the ones that block, and whether the acceptance tests run. */
export interface GateRules {
  readonly draft: GateDraft;
  readonly criteria: CriterionEvidence | null;
  readonly criteriaBlocking: readonly unknown[];
  readonly next: 'acceptance' | 'no-acceptance';
}

/**
 * Decides what follows the checks (and the regression check): the criterion tests (each test the build note quotes
 * must be among the tests the checks ran, and pass), and the job's own rules failing where main's pass or as well.
 * The acceptance tests run whenever the checks ran.
 */
export function decideGateRules(draft: GateDraft, input: { readonly scans: GateScans; readonly ran: GateChecksRan | null; readonly note: GateNote; readonly cfg: Config }): GateRules {
  const problems = [...draft.problems];
  const sections = [...draft.sections];
  const { scans, ran } = input;
  const sets = gateCheckSets(ran);
  const criteria = ran ? criterionEvidence({ spec: input.note.spec, note: input.note.noteText, runs: [...sets.main.results, ...sets.own.results], cfg: input.cfg }) : null;
  const criteriaSection = renderCriterionEvidence(criteria);
  if (criteriaSection) sections.push(criteriaSection);
  const criteriaBlocking = criteria?.mode === 'block' ? criteria.findings : [];
  if (criteriaBlocking.length) problems.push(EVIDENCE_PROBLEM);
  const ownScanBlocking = scans.own.findings.some(isBlocking);
  const ownError = scans.own.error;
  const combined = combineRuleSets({ main: { scanBlocking: scans.scan.blocking, checksPass: sets.main.pass }, job: { scanBlocking: ownScanBlocking, checksPass: sets.own.pass, error: ownError } });
  if (combined.failed.includes('job')) {
    const why = [ownError && `job-config-invalid: ${ownError}`, ...sets.own.results.filter((r) => !r.pass).map((r) => `check \`${r.cmd}\` failed with exit code ${r.code}`), ownScanBlocking && 'its slop and secrets scan blocks (listed below)'];
    problems.push(`The job's own rules (factory/factory.config.json on the branch) fail${combined.failed.includes('main') ? ' too' : " where main's pass"}: ${why.filter(Boolean).join('; ')}.`);
  }
  return { draft: { problems, sections }, criteria, criteriaBlocking, next: ran ? 'acceptance' : 'no-acceptance' };
}

/** A test check's verdict as the gate file reads it: whether it passed, its reason, its section and its record. */
export interface GateTestVerdict {
  readonly pass: boolean;
  readonly reason: string | null;
  readonly section: string | null;
  readonly record: unknown;
}

/**
 * Decides what the acceptance check's verdict adds (its section, its failing output, and its reason when it fails),
 * and whether the mutation check runs: only after checks that ran, when nothing so far is a problem, since a mutant
 * of code that already fails proves nothing.
 */
export function decideGateAcceptance(draft: GateDraft, input: { readonly ran: boolean; readonly acceptance: (GateTestVerdict & { readonly logs: readonly string[] }) | null }): { readonly draft: GateDraft; readonly next: 'mutation' | 'no-mutation' } {
  const problems = [...draft.problems];
  const sections = [...draft.sections];
  const { acceptance } = input;
  if (acceptance?.section) sections.push(acceptance.section, ...acceptance.logs);
  if (acceptance && !acceptance.pass) problems.push(acceptance.reason ?? '');
  return { draft: { problems, sections }, next: input.ran && !problems.length ? 'mutation' : 'no-mutation' };
}

/** Decides what the mutation check's verdict adds: its section, and its reason when it fails. */
export function decideGateMutation(draft: GateDraft, mutation: GateTestVerdict | null): GateDraft {
  const problems = [...draft.problems];
  const sections = [...draft.sections];
  if (mutation?.section) sections.push(mutation.section);
  if (mutation && !mutation.pass) problems.push(mutation.reason ?? '');
  return { problems, sections };
}

/** The commits of an attribution check that fail it: those missing this job's trailers, those naming another job, those with a bad stage. */
export const unattributedCommits = (a: Attribution): AttributedCommit[] => [...a.missing, ...a.foreign, ...a.badStage];
