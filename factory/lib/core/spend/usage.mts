// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// Usage and cost: reading a transcript, usage records and their sums, and the identity of each agent run.
// Callers import from core.mts, not from here.
import { isObject, isPlain, lookup, own, ownField } from '../values.mts';
import { priceRecord, tokenCount } from '../pricing.mts';
import type { Job } from '../types.mts';
import { listOf } from './shared.mts';

// ---------------------------------------------------------------- usage and cost

// The shapes a value read from a transcript or its file name must have before it is stored. Anything
// else is not stored: the values are bounded so free text cannot travel into job.json through them.
export const TRANSCRIPT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MODEL_ID = /^[a-z0-9.-]{1,64}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const isIsoTime = (v: unknown): v is string => typeof v === 'string' && ISO_TIME.test(v);
// Who ran an agent: names and a version from flags or a transcript, and the sha256 of the brief it read.
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;
const CLI_NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const CLI_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/;
const BRIEF_HASH = /^[0-9a-f]{64}$/;
const fits = (shape: RegExp, v: unknown): v is string => typeof v === 'string' && shape.test(v);

/** The token kinds a transcript message and a usage record count. */
const TOKEN_KINDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'] as const;

/** One assistant message of a transcript, as parseTranscriptUsage keeps it. */
export interface TranscriptMessage {
  id: string;
  at: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  fast: boolean;
  usGeo: boolean;
  version: string | null;
}

/** What parseTranscriptUsage read out of a transcript. */
export interface TranscriptUsage {
  messages: TranscriptMessage[];
  usageLines: number;
  skipped: number;
}

/**
 * Reads token usage out of a harness transcript (one JSON object per line). Only assistant lines
 * with a message id and a usage object count, and only the fields named here are read, so no text
 * of the conversation can reach factory state. A line whose id, model or time is not of a safe shape
 * is skipped, as an unparsable line is. One message id is counted once, with the values of its last
 * line, at the position of its first. Each message also keeps its line's version when it has the CLI-version shape, else null.
 */
export function parseTranscriptUsage(lines: Iterable<unknown> | null | undefined): TranscriptUsage {
  const byId = new Map<string, TranscriptMessage>();
  let usageLines = 0;
  let skipped = 0;
  for (const line of lines || []) {
    if (!String(line).trim()) continue;
    let entry: unknown;
    try { entry = JSON.parse(String(line)); } catch { skipped++; continue; }
    if (!isObject(entry)) continue;
    const m = entry.message;
    if (entry.type !== 'assistant' || !isPlain(m) || typeof m.id !== 'string' || !isPlain(m.usage)) continue;
    if (m.model === '<synthetic>') { usageLines++; continue; }
    if (!TRANSCRIPT_ID.test(m.id) || typeof m.model !== 'string' || !MODEL_ID.test(m.model) || !isIsoTime(entry.timestamp)) { skipped++; continue; }
    usageLines++;
    const u = m.usage;
    byId.set(m.id, {
      id: m.id, at: entry.timestamp, model: m.model,
      input: tokenCount(u.input_tokens), output: tokenCount(u.output_tokens), cacheRead: tokenCount(u.cache_read_input_tokens), cacheWrite: tokenCount(u.cache_creation_input_tokens),
      cacheWrite1h: tokenCount(isPlain(u.cache_creation) ? u.cache_creation.ephemeral_1h_input_tokens : 0),
      fast: u.speed === 'fast', usGeo: u.inference_geo === 'us',
      version: fits(CLI_VERSION, entry.version) ? entry.version : null,
    });
  }
  const counted = (m: TranscriptMessage): boolean => m.input + m.output + m.cacheRead + m.cacheWrite > 0;
  return { messages: [...byId.values()].filter(counted), usageLines, skipped };
}

/** Where the last record of one transcript ended. */
export interface TranscriptMark {
  lastMessageId: unknown;
  lastAt: unknown;
}

/** The high-water mark of one transcript: the slice of the newest transcript record with this exact key, across all jobs. */
export function findMark(jobs: readonly Job[] | null | undefined, session: unknown, agent: unknown): TranscriptMark | null {
  let best: Record<string, unknown> | null = null;
  let bestSlice: Record<string, unknown> | null = null;
  for (const j of jobs || []) {
    for (const r of listOf(j.usage)) {
      const slice = isObject(r) ? r.slice : undefined;
      if (!isObject(r) || r.source !== 'transcript' || !isObject(slice) || slice.session !== session || slice.agent !== agent) continue;
      if (!best || String(r.recordedAt) > String(best.recordedAt)) [best, bestSlice] = [r, slice];
    }
  }
  return best && bestSlice && { lastMessageId: bestSlice.lastMessageId, lastAt: bestSlice.lastAt };
}

/** The messages sliceAfterMark gives: those not recorded yet, and whether it fell back to the mark's time. */
export interface MarkSlice {
  messages: TranscriptMessage[];
  fallback: boolean;
  noTime?: true;
}

/**
 * The messages not recorded yet: those after the mark's message. When that message is gone (the file
 * was rewritten), those newer than its time, flagged as a fallback so the caller warns; when the mark
 * has no usable time either, none, flagged `noTime` so the caller says so. Never the whole file again.
 */
export function sliceAfterMark(messages: TranscriptMessage[], mark: TranscriptMark | null | undefined): MarkSlice {
  if (!mark) return { messages, fallback: false };
  const i = messages.findIndex((m) => m.id === mark.lastMessageId);
  if (i >= 0) return { messages: messages.slice(i + 1), fallback: false };
  const lastAt = mark.lastAt;
  if (!isIsoTime(lastAt)) return { messages: [], fallback: true, noTime: true };
  return { messages: messages.filter((m) => m.at > lastAt), fallback: true };
}

/** Who ran an agent, as a usage record stores it: each field of its shape, else unknown (null for the hash). */
export interface RunIdentityFields {
  agent: string;
  cli: string;
  cliVersion: string;
  briefHash: string | null;
}

/** One kind of call and the characters its results put into context. */
export interface ContextTop {
  key: string;
  chars: number;
  calls: number;
}

/** What filled one slice's context, as transcriptContext measures it. */
export interface TranscriptContext {
  toolChars: number;
  calls: number;
  top: ContextTop[];
}

/** The slice of a transcript a usage record covers. */
export interface UsageSlice {
  session: string;
  agent: string | null;
  firstMessageId: string;
  lastMessageId: string;
  firstAt: string;
  lastAt: string;
  lastContext: number;
}

/** A transcript usage record as usageRecords writes it into job.usage. */
export interface UsageRecord {
  stage: string;
  model: string;
  source: 'transcript';
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  premium?: { fast: number; usGeo: number };
  messages: number;
  run: string;
  slice: UsageSlice;
  identity: RunIdentityFields;
  ms: number | null;
  recordedAt: string;
  context?: TranscriptContext;
}

/** What usageRecords is told about the run. */
export interface UsageRecordOptions {
  stage: string;
  session: string;
  agent?: string | null;
  ms?: number | null;
  identity?: unknown;
  context?: TranscriptContext | null;
  now?: string;
}

/**
 * One usage record per model in the slice, models in first-seen order. Records are built key by key,
 * never by spreading a parsed object, so a new transcript field cannot leak into job.json.
 * The call's `ms` goes on its first record only, so a sum over `ms` counts the run once.
 * Each record carries its own copy of the run's identity (identity), and the slice the time of its first message (firstAt).
 * `context`, what transcriptContext found the slice's tool calls read, goes on the first record only, as `ms` does.
 */
export function usageRecords(messages: readonly TranscriptMessage[] | null | undefined, { stage, session, agent = null, ms = null, identity = null, context = null, now = new Date().toISOString() }: UsageRecordOptions): UsageRecord[] {
  if (!messages?.length) return [];
  const first = messages[0];
  const last = messages.at(-1);
  if (first === undefined || last === undefined) return [];
  // The context size at the run's last message; its output becomes input on the next turn.
  const lastContext = tokenCount(last.input) + tokenCount(last.cacheRead) + tokenCount(last.cacheWrite) + tokenCount(last.output);
  const byModel = new Map<string, Record<typeof TOKEN_KINDS[number] | 'fast' | 'usGeo' | 'messages', number>>();
  for (const m of messages) {
    let t = byModel.get(m.model);
    if (!t) { t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, fast: 0, usGeo: 0, messages: 0 }; byModel.set(m.model, t); }
    for (const k of TOKEN_KINDS) t[k] += m[k];
    [t.fast, t.usGeo, t.messages] = [t.fast + (m.fast ? 1 : 0), t.usGeo + (m.usGeo ? 1 : 0), t.messages + 1];
  }
  return [...byModel].map(([model, t], i): UsageRecord => ({
    stage, model, source: 'transcript',
    input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite, cacheWrite1h: t.cacheWrite1h,
    ...(t.fast || t.usGeo ? { premium: { fast: t.fast, usGeo: t.usGeo } } : {}),
    messages: t.messages, run: `${session}:${agent ?? 'main'}:${last.id}`,
    slice: { session, agent, firstMessageId: first.id, lastMessageId: last.id, firstAt: first.at, lastAt: last.at, lastContext },
    identity: readIdentity(identity),
    ms: i === 0 ? ms : null, recordedAt: now,
    ...(i === 0 && isPlain(context) && { context: { toolChars: context.toolChars, calls: context.calls, top: context.top.map((c) => ({ key: c.key, chars: c.chars, calls: c.calls })) } }),
  }));
}

/** Usage summed over records: tokens by kind, the priced cost, and what could not be priced. */
export interface UsageBucket {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  messages: number;
  cost: number | null;
  unpriced: Record<string, number>;
  premiumMessages: number;
  legacyTokens: number;
  legacyCost: number | null;
}

export const usageBucket = (): UsageBucket => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, messages: 0, cost: null, unpriced: {}, premiumMessages: 0, legacyTokens: 0, legacyCost: null });

// Legacy records (no `source`, or `--tokens`) hold one number that is not split by kind: it is kept
// apart, and priced only by a top-level flat rate (`pricing.opus: 15`), never mixed into `cost`.
export function addToBucket(b: UsageBucket, r: Record<string, unknown>, pricing: unknown): void {
  if (r.source !== 'transcript') {
    const tokens = tokenCount(r.tokens);
    b.legacyTokens += tokens;
    const rate = isPlain(pricing) && Object.hasOwn(pricing, String(r.model)) ? pricing[String(r.model)] : undefined;
    if (typeof rate === 'number' && Number.isFinite(rate)) b.legacyCost = (b.legacyCost ?? 0) + (tokens / 1e6) * rate;
    return;
  }
  for (const k of [...TOKEN_KINDS, 'messages'] as const) b[k] += tokenCount(r[k]);
  const premium = r.premium;
  b.premiumMessages += tokenCount(isObject(premium) ? premium.fast : undefined) + tokenCount(isObject(premium) ? premium.usGeo : undefined);
  const { cost } = priceRecord(r, pricing);
  if (cost !== null) { b.cost = (b.cost ?? 0) + cost; return; }
  const model = String(r.model || 'unknown');
  b.unpriced[model] = own(b.unpriced, model, () => 0) + tokenCount(r.input) + tokenCount(r.output) + tokenCount(r.cacheRead) + tokenCount(r.cacheWrite);
}

/** summarizeUsage's answer: one bucket overall, and one per stage, per model and per CLI. */
export interface UsageSummary {
  total: UsageBucket;
  byStage: Record<string, UsageBucket>;
  byModel: Record<string, UsageBucket>;
  byCli: Record<string, UsageBucket>;
}

/** Usage records summed into one bucket overall, and one per stage, per model and per CLI (runIdentity), each in first-recorded order. */
export function summarizeUsage(records: unknown, pricing: unknown = {}): UsageSummary {
  const out: UsageSummary = { total: usageBucket(), byStage: {}, byModel: {}, byCli: {} };
  for (const r of listOf(records)) {
    if (!isPlain(r)) continue;
    addToBucket(out.total, r, pricing);
    addToBucket(own(out.byStage, String(r.stage || 'unknown'), usageBucket), r, pricing);
    addToBucket(own(out.byModel, String(r.model || 'unknown'), usageBucket), r, pricing);
    addToBucket(own(out.byCli, runIdentity(r).cli, usageBucket), r, pricing);
  }
  return out;
}

// The four identity fields of a stored or given identity object, each of its shape or unknown (null for the hash).
function readIdentity(identity: unknown): RunIdentityFields {
  const name = (shape: RegExp, key: string): string => { const v = ownField(identity, key); return fits(shape, v) ? v : 'unknown'; };
  const hash = ownField(identity, 'briefHash');
  return {
    agent: name(AGENT_NAME, 'agent'), cli: name(CLI_NAME, 'cli'), cliVersion: name(CLI_VERSION, 'cliVersion'),
    briefHash: fits(BRIEF_HASH, hash) ? hash : null,
  };
}

/**
 * Who ran an agent, from the orchestrator's flags, then the transcript, then `unknown`: a value is used only
 * when it is a string of its field's shape. `cli` has no transcript source. Warns about a flag that was given
 * but not used, and about a valid --agent that differs from a valid transcript agent type. Never throws.
 * input: { flags: { agent, cli, cliVersion }, transcript: { agentType, version } | null, briefHash }.
 */
export function resolveRunIdentity(input: unknown): { identity: RunIdentityFields; warnings: string[] } {
  const flags = ownField(input, 'flags');
  const transcript = ownField(input, 'transcript');
  const warnings: string[] = [];
  const pick = (shape: RegExp, key: string, flag: string, fromTranscript: string | null): string => {
    const given = ownField(flags, key);
    if (fits(shape, given)) return given;
    if (given !== undefined) warnings.push(`Warning: the --${flag} value is not of the expected shape; it was not recorded.`);
    const found = fromTranscript === null ? undefined : ownField(transcript, fromTranscript);
    return fits(shape, found) ? found : 'unknown';
  };
  const hash = ownField(input, 'briefHash');
  const identity = {
    agent: pick(AGENT_NAME, 'agent', 'agent', 'agentType'),
    cli: pick(CLI_NAME, 'cli', 'cli', null),
    cliVersion: pick(CLI_VERSION, 'cliVersion', 'cli-version', 'version'),
    briefHash: fits(BRIEF_HASH, hash) ? hash : null,
  };
  const flagAgent = ownField(flags, 'agent');
  const agentType = ownField(transcript, 'agentType');
  if (fits(AGENT_NAME, flagAgent) && fits(AGENT_NAME, agentType) && flagAgent !== agentType && flagAgent !== agentType.slice(agentType.lastIndexOf(':') + 1)) {
    warnings.push(`Warning: --agent ${flagAgent} differs from the transcript's agent type ${agentType}; ${flagAgent} was recorded.`);
  }
  return { identity, warnings };
}

// The brief file in a job folder that the agent of each stage reads. Read only through Object.hasOwn.
const STAGE_BRIEFS: Readonly<Record<string, string>> = {
  intake: 'brief-intake.md', design: 'brief-design.md', spec: 'brief-spec.md', grill: 'brief-grill.md',
  build: 'brief-builder.md', review: 'brief-reviewers.md', approve: 'brief.md', decompose: 'brief.md',
};

/** The brief file the agent of `stage` reads, or null for a stage without one and for any non-string. Never throws. */
export function briefFileFor(stage: unknown): string | null {
  return lookup(STAGE_BRIEFS, stage) ?? null;
}

/** A usage record's identity and the times its run started and ended. */
export interface RunIdentity extends RunIdentityFields {
  startedAt: string | null;
  endedAt: string | null;
}

/**
 * The one reader of a usage record's identity: agent, cli, cliVersion and briefHash from `identity` (unknown,
 * or null for the hash, when absent or not of their shape, as in records written before #104), and the run's
 * start and end from `slice.firstAt` and `slice.lastAt` when they are ISO times, else null. Never throws.
 */
export function runIdentity(record: unknown): RunIdentity {
  const slice = ownField(record, 'slice');
  const time = (key: string): string | null => { const v = ownField(slice, key); return isIsoTime(v) ? v : null; };
  return { ...readIdentity(ownField(record, 'identity')), startedAt: time('firstAt'), endedAt: time('lastAt') };
}

/** One row of runsByStage: a stage and who ran it, the models used and the number of runs. */
export interface StageRuns {
  stage: string;
  agent: string;
  cli: string;
  cliVersion: string;
  models: string[];
  runs: number;
}

/**
 * One row per distinct (stage, agent, cli, cliVersion), in first-seen order: the distinct models, and the number
 * of runs (distinct `run` strings of transcript records, plus one per other record). Never throws.
 */
export function runsByStage(records: unknown): StageRuns[] {
  const rows = new Map<string, { row: StageRuns; runs: Set<string> }>();
  for (const r of listOf(records)) {
    if (!isPlain(r)) continue;
    const stage = typeof r.stage === 'string' && r.stage ? r.stage : 'unknown';
    const { agent, cli, cliVersion } = runIdentity(r);
    const key = JSON.stringify([stage, agent, cli, cliVersion]);
    let entry = rows.get(key);
    if (!entry) { entry = { row: { stage, agent, cli, cliVersion, models: [], runs: 0 }, runs: new Set() }; rows.set(key, entry); }
    const { row, runs } = entry;
    const model = typeof r.model === 'string' && r.model ? r.model : 'unknown';
    if (!row.models.includes(model)) row.models.push(model);
    if (r.source === 'transcript' && typeof r.run === 'string') {
      if (!runs.has(r.run)) { runs.add(r.run); row.runs++; }
    } else row.runs++;
  }
  return [...rows.values()].map(({ row }) => row);
}
