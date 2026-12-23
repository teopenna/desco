// Part of factory/lib/core.mts, split by area: the commands area (#588), what the usage command of the job program
// decides, and the spend lines `status` prints from usage.mts. The usage command decides in phases, since what it
// does next depends on what it read: decideUsageStart, then for a legacy record decideUsageLegacy, and for a
// transcript decideUsageRead, decideUsageSlice and decideUsageRecords. The command (factory/cli/job/usage.mts) reads
// what each phase names and applies the last one. Callers import from core.mts.
import { RESUME_STAGES, TRANSCRIPT_ID, briefFileFor, changedLines, findMark, parseTranscriptUsage, resolveRunIdentity, runsByStage, sliceAfterMark, summarizeUsage, transcriptContext, usagePasses, usageRecords } from '../spend/index.mts';
import { fmtTokens } from '../next/index.mts';
import { atlasHash } from '../context/index.mts';
import { dig, isPlain } from '../values.mts';
import type { RunIdentityFields, SpendCause, SpendGroup, SpendRules, SpendVerdict, TranscriptMessage, UsageBucket, UsagePass, UsageRecord } from '../spend/index.mts';
import type { Job } from '../types.mts';
import type { FlagInput, Refusal } from './feedback.mts';

const USAGE_HELP = 'Usage: usage <job> --stage <name> (--transcript <file> | --tokens <n> [--model <model>]) [--ms <n>] [--agent <name>] [--cli <name>] [--cli-version <v>]';
// --tokens is a count in decimal digits; --ms a number of milliseconds, with or without a fraction.
const COUNT = /^[0-9]{1,15}$/;
const MS = /^[0-9]{1,15}(?:\.[0-9]{1,6})?$/;
// A subagent's meta file holds two short fields; anything larger or odd is treated as absent.
const META_MAX_BYTES = 65536;

/** The flags of the usage command, each as the command line gave it. */
export interface UsageFlags {
  readonly stage: FlagInput;
  readonly transcript: FlagInput;
  readonly tokens: FlagInput;
  readonly model: FlagInput;
  readonly ms: FlagInput;
  readonly agent: FlagInput;
  readonly cli: FlagInput;
  readonly cliVersion: FlagInput;
}

/** The facts decideUsageStart reads: the flags, and the --transcript path's file name and folder names. */
export interface UsageStartInput {
  readonly flags: UsageFlags;
  /** The file name of the --transcript path (its basename). */
  readonly transcriptName: string;
  /** The name of each folder above the resolved --transcript path, nearest first, ending with the root's (often ''). */
  readonly transcriptFolders: readonly string[];
}

/** Which transcript a usage record slices: its session, and its subagent or null for the main session. */
export interface TranscriptKey {
  readonly session: string;
  readonly agent: string | null;
}

/** The flags that name who ran the agent, as resolveRunIdentity reads them. */
export interface IdentityFlags {
  readonly agent: FlagInput;
  readonly cli: FlagInput;
  readonly cliVersion: FlagInput;
}

/** A legacy usage record (`--tokens`), as the usage command appends it to job.usage, in this key order. */
export interface LegacyUsageRecord {
  readonly stage: string;
  /** `--model`, or unknown; a bare --model is stored as true, as it always was. */
  readonly model: string | true;
  readonly tokens: number;
  readonly ms: number | null;
  readonly source: 'legacy';
  readonly identity: RunIdentityFields;
  readonly recordedAt: string;
}

/** A legacy record to make once the brief is read: the stage, tokens, model and time, and the brief file to hash (or none). */
export interface LegacyUsageStart {
  readonly kind: 'legacy';
  readonly stage: string;
  readonly tokens: number;
  readonly model: string | true;
  readonly ms: number | null;
  readonly identityFlags: IdentityFlags;
  /** The file in the job folder whose hash names the brief the agent read, or null for a stage without one. */
  readonly brief: string | null;
}

/** A transcript to read: the --transcript path, the key its name gives, the stage and the time. */
export interface TranscriptUsageStart {
  readonly kind: 'transcript';
  readonly stage: string;
  readonly path: string;
  /** The path's file name, the only part a message names: its folder holds the user's home folder name. */
  readonly name: string;
  readonly key: TranscriptKey;
  readonly ms: number | null;
  readonly identityFlags: IdentityFlags;
}

/** The usage command's first decision: a refusal, a legacy record to make, or a transcript to read. */
export type UsageStart = Refusal | LegacyUsageStart | TranscriptUsageStart;

/** What a usage command records and says: warnings to print first, the records to append to job.usage, then its message. */
export interface UsageRecording<R> {
  readonly kind: 'record';
  readonly warnings: readonly string[];
  readonly records: readonly R[];
  readonly message: string;
}

/** Reading the --transcript file: its text, or the error code it failed with. */
export type TranscriptRead = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: unknown };

/** A transcript that was read and holds usage: the warnings to print, its lines and the messages it counts. */
export interface ParsedTranscript {
  readonly kind: 'parsed';
  readonly warnings: readonly string[];
  readonly lines: readonly string[];
  readonly messages: readonly TranscriptMessage[];
}

/** The second decision of a transcript: a refusal, or the parsed transcript; the command then reads every job for the mark. */
export type UsageRead = Refusal | ParsedTranscript;

/** A meta file to read beside a subagent's transcript: its name and the most bytes it may have. */
export interface MetaFileRead {
  readonly name: string;
  readonly maxBytes: number;
}

/** New messages to record once the meta file (when named) and the brief are read. */
export interface UsageSliceToRecord {
  readonly kind: 'identify';
  readonly warnings: readonly string[];
  readonly messages: readonly TranscriptMessage[];
  /** The subagent's meta file, beside the transcript, or null for the main session. */
  readonly meta: MetaFileRead | null;
  readonly brief: string | null;
}

/** The third decision of a transcript: a refusal, nothing new to record (warnings, then the message), or messages to record. */
export type UsageSlice =
  | Refusal
  | { readonly kind: 'nothing'; readonly warnings: readonly string[]; readonly message: string }
  | UsageSliceToRecord;

/** The facts the last phase of a transcript reads: the meta file's text, the brief's bytes, the main checkout and the time. */
export interface UsageRecordsInput {
  /** The meta file's text as utf8, or null when none was named or it is missing, too large or not a regular file. */
  readonly metaText: string | null;
  /** The brief's bytes, or null when none was named or it is missing or not a regular file. */
  readonly briefBytes: Uint8Array | null;
  /** The main checkout, which transcriptContext strips from the paths it reports. */
  readonly root: string;
  readonly now: string;
}

/**
 * The transcript's key, from its path alone: `<session>/subagents/[...]/agent-<id>.jsonl` is a subagent run,
 * `<session>.jsonl` the main session. Ids of any other shape are refused, so the key stored in job.json is always a
 * short opaque id.
 */
function transcriptKey(name: string, folders: readonly string[]): TranscriptKey | null {
  const ids = (key: TranscriptKey): TranscriptKey | null => (TRANSCRIPT_ID.test(key.session) && (key.agent === null || TRANSCRIPT_ID.test(key.agent)) ? key : null);
  const agent = /^agent-(.+)\.jsonl$/.exec(name);
  if (agent) {
    // The root, last, is never a subagents folder: it has no folder above it to name the session.
    for (let i = 0; i + 1 < folders.length; i++) {
      if (folders[i] === 'subagents') return ids({ session: folders[i + 1] ?? '', agent: agent[1] ?? '' });
    }
    return null;
  }
  const main = /^(.+)\.jsonl$/.exec(name);
  return main && name !== 'journal.jsonl' ? ids({ session: main[1] ?? '', agent: null }) : null;
}

/**
 * Decides what the usage command does first: refused without a --stage, without exactly one of --transcript and
 * --tokens, with --tokens that is no count in decimal digits, with --ms that is no number, with a bare --model or
 * --ms, or with a transcript whose name is not one it reads; otherwise
 * a legacy record of --tokens, or the transcript to read. --ms is the run's time, null when absent or 0.
 */
export function decideUsageStart(input: UsageStartInput): UsageStart {
  const { flags } = input;
  const hasTranscript = flags.transcript !== undefined;
  if (!flags.stage || flags.stage === true || hasTranscript === (flags.tokens !== undefined)) return { kind: 'refuse', message: USAGE_HELP };
  // A flag given no value, or a value that is no number, is refused before anything is recorded (#596).
  if (flags.model === true || (flags.ms !== undefined && (flags.ms === true || !MS.test(flags.ms)))) return { kind: 'refuse', message: USAGE_HELP };
  const ms = Number(flags.ms) || null;
  const identityFlags = { agent: flags.agent, cli: flags.cli, cliVersion: flags.cliVersion };
  if (!hasTranscript) {
    if (flags.tokens === true || flags.tokens === undefined || !COUNT.test(flags.tokens)) return { kind: 'refuse', message: USAGE_HELP };
    const tokens = Number(flags.tokens);
    return { kind: 'legacy', stage: flags.stage, tokens, model: flags.model || 'unknown', ms, identityFlags, brief: briefFileFor(flags.stage) };
  }
  // A bare --transcript names no file.
  const path = flags.transcript === true ? null : flags.transcript;
  const key = path === null ? null : transcriptKey(input.transcriptName, input.transcriptFolders);
  if (!key || path === null) return { kind: 'refuse', message: `${USAGE_HELP}\nThe transcript's name is not one this command reads: expected <session>.jsonl or <session>/subagents/agent-<id>.jsonl, with ids of letters, digits, _ and - only.` };
  return { kind: 'transcript', stage: flags.stage, path, name: input.transcriptName, key, ms, identityFlags };
}

/** Who ran the agent: resolveRunIdentity over the flags, the transcript's values and the hash of the brief's bytes. */
function identityOf(flags: IdentityFlags, transcript: { agentType: unknown; version: unknown } | null, briefBytes: Uint8Array | null) {
  return resolveRunIdentity({
    flags: { agent: flags.agent, cli: flags.cli, cliVersion: flags.cliVersion },
    transcript,
    briefHash: briefBytes ? atlasHash(briefBytes) : null,
  });
}

/** Decides the legacy record of --tokens: who ran it (with a warning for each flag not used), the record and the message. */
export function decideUsageLegacy(start: LegacyUsageStart, facts: { readonly briefBytes: Uint8Array | null; readonly now: string }): UsageRecording<LegacyUsageRecord> {
  const { identity, warnings } = identityOf(start.identityFlags, null, facts.briefBytes);
  const record: LegacyUsageRecord = { stage: start.stage, model: start.model, tokens: start.tokens, ms: start.ms, source: 'legacy', identity, recordedAt: facts.now };
  return { kind: 'record', warnings, records: [record], message: `Recorded ${start.tokens} tokens for ${start.stage}.` };
}

/**
 * Decides what a read transcript holds: refused when it could not be read (naming only the file and the error code,
 * since its folder holds the user's home folder name) or when it has no usage line; otherwise its counted messages,
 * with a warning when lines were skipped.
 */
export function decideUsageRead(start: TranscriptUsageStart, read: TranscriptRead): UsageRead {
  if (!read.ok) return { kind: 'refuse', message: `Cannot read transcript ${start.name}: ${String(read.code || 'unreadable')}` };
  const lines = read.text.split(/\r?\n/);
  const parsed = parseTranscriptUsage(lines);
  if (!parsed.usageLines) return { kind: 'refuse', message: 'no usage found in transcript; has the format changed?' };
  const warnings = parsed.skipped ? [`Warning: skipped ${parsed.skipped} transcript lines that are not JSON or whose id, model or time is not of the expected shape; their usage is not counted.`] : [];
  return { kind: 'parsed', warnings, lines, messages: parsed.messages };
}

/**
 * Decides which messages are new: those after the newest record of the same transcript across `jobs`, so nothing is
 * charged twice. Refused when that record's message is gone and its time unknown; warns when it falls back to the
 * time; says so when nothing is new; otherwise names the meta file of a subagent and the stage's brief to read.
 */
export function decideUsageSlice(start: TranscriptUsageStart, parsed: ParsedTranscript, facts: { readonly jobs: readonly Job[] }): UsageSlice {
  const mark = findMark(facts.jobs, start.key.session, start.key.agent);
  const { messages, fallback, noTime } = sliceAfterMark([...parsed.messages], mark);
  if (noTime) return { kind: 'refuse', message: 'The last recorded message of this transcript is no longer in it, and its time is unknown; nothing recorded.' };
  const warnings = fallback ? [`Warning: the last recorded message is no longer in the transcript; counting messages after ${String(mark?.lastAt)}.`] : [];
  if (!messages.length) return { kind: 'nothing', warnings, message: mark ? `No new usage since ${String(mark.lastAt)}.` : 'No new usage in the transcript.' };
  const meta = start.key.agent === null ? null : { name: `agent-${start.key.agent}.meta.json`, maxBytes: META_MAX_BYTES };
  return { kind: 'identify', warnings, messages, meta, brief: briefFileFor(start.stage) };
}

/** The agent type a subagent's meta file names, or undefined. Only that field is read. */
function metaAgentType(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    const meta: unknown = JSON.parse(text);
    return isPlain(meta) && Object.hasOwn(meta, 'agentType') ? meta.agentType : undefined;
  } catch { return undefined; }
}

/**
 * Decides the transcript's records: who ran it (from the flags, the meta file and the last message's version, with
 * a warning for each flag not used), one record per model with what the slice's tool calls read into context
 * (sizes and kinds only, never the text, #472), and the message naming each model's tokens.
 */
export function decideUsageRecords(start: TranscriptUsageStart, parsed: ParsedTranscript, slice: UsageSliceToRecord, facts: UsageRecordsInput): UsageRecording<UsageRecord> {
  const { messages } = slice;
  const agentType = slice.meta === null ? undefined : metaAgentType(facts.metaText);
  const { identity, warnings } = identityOf(start.identityFlags, { agentType, version: messages.at(-1)?.version }, facts.briefBytes);
  const context = transcriptContext(parsed.lines, new Set(messages.map((m) => m.id)), [facts.root]);
  const records = usageRecords(messages, { stage: start.stage, ...start.key, ms: start.ms, identity, context, now: facts.now });
  const parts = records.map((r) => `${r.model} in ${fmtTokens(r.input)} out ${fmtTokens(r.output)} cache read ${fmtTokens(r.cacheRead)} cache write ${fmtTokens(r.cacheWrite)}`);
  return { kind: 'record', warnings, records, message: `Recorded ${messages.length} messages for ${start.stage}: ${parts.join('; ')}` };
}

// ---------------------------------------------------------------- spend lines, as status prints them

// A bucket's cost; one with unpriced tokens beside a priced part is marked, never shown as complete.
const fmtCost = (b: UsageBucket): string => (b.cost === null ? 'unpriced' : `~$${b.cost.toFixed(2)}${Object.keys(b.unpriced).length ? ' + unpriced' : ''}`);

// The cost of each pass of the spec and build stages, numbered within its stage, e.g. `  passes: build 1 ~$0.40,
// 2 continued ~$0.20`; null unless some stage has two passes or more.
function passesLine(job: Readonly<Job>, pricing: unknown): string | null {
  const passes = usagePasses(job.usage, pricing);
  const byStage = RESUME_STAGES.map((stage): [string, UsagePass[]] => [stage, passes.filter((p) => p.stage === stage)]).filter(([, list]) => list.length);
  if (!byStage.some(([, list]) => list.length > 1)) return null;
  const pass = (p: UsagePass, i: number): string => `${i + 1}${p.kind === 'first' ? '' : ` ${p.kind}`} ${fmtCost(p)}`;
  return `  passes: ${byStage.map(([stage, list]) => `${stage} ${list.map(pass).join(', ')}`).join('; ')}`;
}

/** One job's spend, as `status` prints it at `pricing`: lines with nothing to show are left out. */
export function usageReportLines(job: Readonly<Job>, pricing: unknown): string[] {
  const { total, byStage, byModel, byCli } = summarizeUsage(job.usage, pricing);
  const lines = changedLines(job);
  const spent = (buckets: Record<string, UsageBucket>): string => Object.entries(buckets).filter(([, b]) => b.messages > 0).map(([name, b]) => `${name} ${fmtCost(b)}`).join(', ');
  const out: string[] = [];
  if (total.cost !== null) {
    const pricingAsOf = dig(pricing, 'asOf');
    const asOf = pricingAsOf ? ` (pricing ${String(pricingAsOf)})` : '';
    const per = lines ? ` · ~$${(total.cost / lines).toFixed(3)} per changed line (${lines})` : '';
    out.push(`cost:   ${fmtCost(total)} at standard rates${asOf}${per}`);
  }
  if (total.messages) {
    out.push(`tokens: in ${fmtTokens(total.input)} · out ${fmtTokens(total.output)} · cache read ${fmtTokens(total.cacheRead)} · cache write ${fmtTokens(total.cacheWrite)}`);
    if (total.premiumMessages) out.push(`  premium: ${total.premiumMessages} messages at fast or US-only rates, priced at standard rates`);
    out.push(`  by stage: ${spent(byStage)}`, `  by model: ${spent(byModel)}`, `  by CLI: ${spent(byCli)}`);
  }
  const unpriced = Object.entries(total.unpriced);
  if (unpriced.length) out.push(`  unpriced: ${unpriced.map(([model, n]) => `${model} ${fmtTokens(n)} tokens`).join(', ')}`);
  if (total.legacyTokens) out.push(`  legacy, unsplit: ${fmtTokens(total.legacyTokens)} tokens${total.legacyCost === null ? '' : ` (~$${total.legacyCost.toFixed(2)} at the old flat rate)`}`);
  const runs = runsByStage(job.usage);
  if (runs.length) {
    out.push('  runs:');
    for (const r of runs) {
      const version = r.cliVersion === 'unknown' ? '' : ` ${r.cliVersion}`;
      out.push(`    ${r.stage} ${r.agent} on ${r.models.join(', ')} via ${r.cli}${version} (${r.runs} run${r.runs === 1 ? '' : 's'})`);
    }
  }
  const passes = passesLine(job, pricing);
  if (passes) out.push(passes);
  return out.length ? out : ['usage: none recorded'];
}

const usd = (n: number): string => `~$${n.toFixed(2)}`;
const fmtTokenCount = (n: number): string => fmtTokens(Math.round(n));
const fmtShare = (n: number | null): string => (n === null ? 'none' : `${Math.round(n * 100)}%`);
const NOT_JUDGED_TEXT = { 'no-usage': 'no usage recorded', legacy: 'usage holds legacy records', unpriced: 'usage not fully priced' };

// What a spend group is, after "<N> merged <type> jobs".
function groupText({ band, fallback }: SpendGroup): string {
  const sized = band !== 'unsized';
  if (!fallback) return sized ? ` of ${band} size` : ' with no recorded size';
  return sized ? ` (any size: too few ${band} ones)` : ' (any size: this job has no recorded size)';
}

// One cause of an overspent job, after its number.
function causeText(c: SpendCause): string {
  switch (c.kind) {
    case 'stage': return `${c.stage} stage ${usd(c.cost)} against ${usd(c.norm)} (+$${c.excess.toFixed(2)}): ${c.visits} visits, passes ${c.passes.first} first, ${c.passes.fresh} fresh, ${c.passes.continued} continued`;
    case 'spec-rounds': return `spec rounds: ${c.rounds} against ${c.norm} (+${c.extra})`;
    case 'rework-rounds': {
      const fails = Object.entries(c.reviewerFails).map(([name, n]) => `${name} ${n}`).join(', ');
      return `rework rounds: ${c.rounds} against ${c.norm} (+${c.extra})${fails ? `; reviewer fails: ${fails}` : ''}${c.baseRounds > 0 ? `; base rounds ${c.baseRounds}` : ''}${c.reopenedRule === null ? '' : `; reopened by ${c.reopenedRule}`}`;
    }
    case 'gate-failures': return `gate failures: ${c.failures} against ${c.norm} (+${c.extra})`;
    case 'fresh-passes': return `fresh passes: ${c.fresh} against ${c.norm} (${usd(c.freshCost)}), ${c.continued} continued`;
    case 'sloppy-work': return `sloppy work: ${c.total} against ${c.norm}: ${c.byKind.map((row) => `${row.kind} (${row.stage}) x${row.count}`).join(', ')}`;
    case 'brief-size': return `brief: ${Math.round(c.bytes)} bytes against ${Math.round(c.norm)}`;
    default: return `input: ${fmtTokenCount(c.inputTokens)} tokens against ${fmtTokenCount(c.norm)}, cache-read share ${fmtShare(c.cacheReadShare)} against ${fmtShare(c.normShare)}${c.maxContext === null ? '' : `, largest context ${fmtTokenCount(c.maxContext)} tokens`}`;
  }
}

/** One job's overspend verdict, as `status` prints it under its usage; `rules` are those of the report it came from. */
export function spendVerdictLines(verdict: SpendVerdict | null | undefined, rules: SpendRules): string[] {
  if (!verdict) return [];
  const { status, why, group, cost, median } = verdict;
  if (verdict.status === 'not-judged') return [`spend:  not judged, ${NOT_JUDGED_TEXT[verdict.why]}`];
  if (why === 'no-type') return ['spend:  no norm, the job has no type'];
  if (why === 'too-few') return [`spend:  no norm, only ${group?.jobs} merged ${group?.type} jobs to compare with (fewer than ${rules.minGroup})`];
  // explainSpend gives a judged job its group, cost and median.
  if (!group || cost === null || median === null) return [];
  const of = `${usd(median)} of ${group.jobs} merged ${group.type} jobs${groupText(group)}`;
  if (status === 'within') return [`spend:  within the norm, ${usd(cost)} against a median ${of}`];
  const ratio = median > 0 ? `is ${(cost / median).toFixed(1)}x the median` : 'is above the median';
  return [
    `spend:  overspent, ${usd(cost)} ${ratio} ${of}, ${usd(Number(verdict.excess))} over${verdict.finished ? '' : ' so far'}`,
    ...verdict.causes.map((c, i) => `  ${i + 1}. ${causeText(c)}`),
  ];
}
