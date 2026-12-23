// The shape of the factory's config: DEFAULT_CONFIG in config/defaults.mts with a project's factory.config.json laid over it.
// Types only: nothing here exists at run time, so every import of this file is `import type`.
//
// A config file is written by hand, so these types say what a checked config holds. Code that reads a config before
// it is checked, or reads one a job's own branch carries, takes `unknown` and narrows it.

export type Risk = 'low' | 'medium' | 'high';
export type Surface = 'ui' | 'api' | 'data' | 'pii' | 'auth' | 'infra' | 'deps' | 'perf' | 'docs' | 'logic';
export type JobType = 'feature' | 'bug' | 'refactor' | 'docs' | 'chore' | 'spike';
export type Stage = 'intake' | 'decompose' | 'design' | 'spec' | 'grill' | 'acceptance' | 'build' | 'gate' | 'review' | 'approve' | 'needs-human' | 'merged' | 'rejected' | 'split';
export type TrackerType = 'github' | 'fake' | 'jira' | 'gitlab' | 'azure';
export type CodeHostType = 'github' | 'gitlab' | 'azure';
export type AdapterName = 'claude-code' | 'codex' | 'copilot' | 'gemini' | 'grok' | 'kiro';
export type PermissionMode = 'auto' | 'acceptEdits' | 'dontAsk';
export type ContractsMode = 'off' | 'public' | 'all';
/** A gate check that can be switched off, report to the reviewers, or fail the gate. */
export type CheckMode = 'off' | 'flag' | 'block';

/** One command the gate runs. A bare string is a command with no name. */
export type CheckEntry = string | { name?: string; cmd: string; baselineMs?: number | null; [key: string]: unknown };

/** When a reviewer joins a job's panel: any trigger that fires is enough. */
export interface ReviewerTrigger {
  always?: boolean;
  minRisk?: Risk;
  pain?: Risk;
  surfaces?: Surface[];
  types?: JobType[];
  minLines?: number;
  reviewers?: string[];
}

export interface RoutingConfig {
  always: string[];
  security: ReviewerTrigger;
  privacy: ReviewerTrigger;
  ui: ReviewerTrigger;
  doubt: ReviewerTrigger;
  architecture: ReviewerTrigger;
  performance: ReviewerTrigger;
  simplification: ReviewerTrigger;
  redesign: ReviewerTrigger;
  conflictOnly: string[];
  yield: { minRuns: number; maxFailRate: number; maxRisk: Risk; auditRate: number; keep: string[] };
  /** The project's own reviewers, by name. */
  custom: Record<string, ReviewerTrigger>;
}

/** How one kind of job is run. */
export interface Playbook {
  design: boolean | 'auto';
  specCheck?: boolean;
  autoMerge?: boolean;
  always?: string[];
  approach: string;
  /** Skill names by the role that uses them. */
  skills: Record<string, string[]>;
}

export interface ModelsConfig {
  intake: string;
  decompose: string;
  design: string;
  spec: string;
  grill: string;
  builder: string;
  approver: string;
  planner: string;
  reviewer: Record<Risk, string>;
  [slot: string]: unknown;
}

/** One of the project's own slop rules. */
export interface SlopRule {
  name: string;
  pattern: string;
  paths?: string[];
  message?: string;
  severity?: 'flag' | 'block';
  [key: string]: unknown;
}

export interface SlopConfig {
  mode: 'fail' | 'warn';
  maxDiffLines: number;
  diffCeiling: number | null;
  maxNewFileLines: number;
  ignorePaths: string[];
  generated: string[];
  testPaths: string[];
  rules: SlopRule[];
}

export interface ProbesConfig {
  anchors: string[];
  traceAnchors: string[];
  testAnchors: string[];
  throwClaims: string[];
  docAnchors: string[];
  knownGaps: string | null;
  tools: string[];
}

/** One place the installer gets agent skills from. */
export interface SkillSource {
  source: string;
  claudePlugin?: string;
  skills: string[];
}

/** What one model costs, in dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

/** A cap that is off when null. */
type Cap = number | null;

export interface BudgetConfig {
  unit: string;
  warnAt: number;
  /** Caps for one job, by intake type or `default`, then by risk. */
  job: { default: Record<Risk, Cap>; [type: string]: Partial<Record<Risk, Cap>> };
  instance: { day: Cap; month: Cap };
  runs: { job: Cap; day: Cap };
}

/** A stage the headless orchestrator runs on another CLI or model. */
export interface StageChoice {
  adapter?: AdapterName;
  command?: string;
  model?: string;
}

export interface RunnerConfig {
  adapter: AdapterName;
  command: string | null;
  permissionMode: PermissionMode;
  /** Minutes by stage, with `default` for the rest. */
  timeoutMinutes: Record<string, number>;
  maxBudgetUsd: number | null;
  stages: Record<string, StageChoice>;
  reviewerFamily: 'any' | 'different';
}

/** The tracker block. `jira` is read by jiraConfigProblems, which takes it as it was written. */
export interface TrackerConfig {
  commandPrefix: string;
  trusted: string[];
  type: TrackerType;
  jira?: unknown;
}

/**
 * A checked config. Every key of DEFAULT_CONFIG is named, in its order. A project's file may add blocks other modules
 * own and check themselves (`azure`, `serve`, `team`, `records`, `modelEvidence`): those read as `unknown` here.
 */
export interface Config {
  label: string;
  baseBranch: string | null;
  concurrency: number;
  maxRounds: number;
  maxBaseRounds: number;
  hostWaitMinutes: number;
  maxGateFailures: number;
  worktreeDir: string;
  comments: boolean;
  /** Commands that prepare a fresh worktree; null detects them. */
  setup: string[] | null;
  checks: CheckEntry[];
  regression: { cmd: string | null; paths: string[] | null };
  mutation: { mode: CheckMode; minRisk: Risk; max: number };
  acceptance: { mode: CheckMode; minRisk: Risk };
  planReview: 'high-pain' | 'always' | 'never';
  specReview: boolean;
  maxSpecRounds: number;
  maxAutoAnswers: number;
  grill: { fullReadAbove: number };
  specSize: { budget: number; ceiling: number };
  resume: { enabled: boolean; maxIdleMinutes: number; maxContextTokens: number };
  contextPack: { maxBytes: number };
  atlas: { maxBytes: number };
  notes: { freshDays: number; maxBytes: number };
  profile: { maxBytes: number };
  learning: { correctionWindowDays: number; ignoreAuthors: string[] };
  models: ModelsConfig;
  routing: RoutingConfig;
  /** Globs that mark a changed path as touching a surface. */
  surfacePaths: Partial<Record<Surface, string[]>>;
  fastLane: { types: JobType[]; paths: string[]; exclude: string[] };
  playbooks: Record<JobType, Playbook>;
  recurrence: { escalateAt: number; commonFileJobs: number };
  memory: { maxLessonsInBrief: number; promoteAfter: number; sampleCleanJobs: number; retroBatch: number; retireAfterJobs: number };
  tracker: TrackerConfig;
  codeHost: { type: CodeHostType };
  approval: { autoMerge: boolean; mergeMethod: string; auditRate: number; escalateRisk: Risk[]; escalatePaths: string[] };
  charter: string[];
  frontPage: string[];
  designTriggers: { paths: string[]; surfaces: Surface[]; keywords: string[] };
  contracts: ContractsMode;
  strictCompiler: CheckMode;
  evidence: CheckMode;
  slop: SlopConfig;
  probes: ProbesConfig;
  /** `sources` entries are read by the collector, which checks each as it was written. */
  collect: { label: string; autoQueue: boolean; maxPerRun: number; sources: unknown[] };
  planner: { enabled: boolean; autoPick: boolean; priorityLabels: string[]; skipLabels: string[]; roadmap: number | null; maxBytes: number };
  skills: { autoInstall: boolean; installer: string; optional: string[]; sources: SkillSource[] };
  pricing: { source: string; asOf: string; models: Record<string, ModelPrice> };
  budget: BudgetConfig;
  dashboard: { port: number };
  duplication: { mode: CheckMode; minLines: number };
  growth: { overFactor: number; minExcess: number; budget: number | null };
  runner: RunnerConfig;
  [block: string]: unknown;
}
