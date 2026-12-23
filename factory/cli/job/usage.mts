// Part of the job program (factory/cli/job.mts): the usage command and the spend report status and stats print (#582).
// What the command decides is a pure function in factory/lib/core/commands/usage.mts (#588), in phases: it gathers
// the facts each phase names, calls it, and applies the last one. The spend lines are made there too.
import { basename, dirname, join, resolve } from 'node:path';
import {
  decideUsageLegacy,
  decideUsageRead,
  decideUsageRecords,
  decideUsageSlice,
  decideUsageStart,
  explainSpend,
  spendVerdictLines,
  usageReportLines,
} from '../../lib/core.mts';
import {
  ROOT,
  jobDir,
  saveJob,
} from '../../lib/env.mts';
import {
  jobFileSize,
  readTextFile,
  regularFileBytes,
} from '../../lib/job-files.mts';
import { flagText } from './args.mts';
import { cfg, fail, say } from './session.mts';
import { listJobs, loadJob } from './jobs.mts';
import type { Job } from '../../lib/core/types.mts';
import type { SpendReport, SpendRules, SpendVerdict } from '../../lib/core/spend/index.mts';
import type { Args } from './args.mts';
import type { JobRecord, ListedJob } from './jobs.mts';

// The name of each folder above `file`, resolved, nearest first and the root last: basename/dirname, so either
// separator works on Windows.
function folderNames(file: string): string[] {
  const out: string[] = [];
  for (let dir = dirname(resolve(file)); ; dir = dirname(dir)) {
    out.push(basename(dir));
    if (dirname(dir) === dir) return out;
  }
}

// The bytes of the job's brief file `name`, or null for no name (as the decision gives it) or a file that is not there.
const briefBytesOf = (job: JobRecord, name: string | null): Buffer | null => (name ? regularFileBytes(join(jobDir(job.id), name)) : null);

// Records what an agent run, or the orchestrator's own session, spent. With --transcript, only the
// messages after the newest record of the same transcript are counted, so nothing is charged twice.
// The path is never stored or printed to stdout: it holds the user's home folder name.
// --agent, --cli and --cli-version name who ran it; resolveRunIdentity in core.mts decides what is stored.
export const usageCommand: (args: Args) => void = ({ _, flags }) => {
  const job = loadJob(_[0]);
  const transcript = flagText(flags.transcript) ?? '';
  const start = decideUsageStart({
    flags: { stage: flags.stage, transcript: flags.transcript, tokens: flags.tokens, model: flags.model, ms: flags.ms, agent: flags.agent, cli: flags.cli, cliVersion: flags['cli-version'] },
    transcriptName: basename(transcript),
    transcriptFolders: folderNames(transcript),
  });
  if (start.kind === 'refuse') fail(start.message);
  const now = new Date().toISOString();
  if (start.kind === 'legacy') {
    const done = decideUsageLegacy(start, { briefBytes: briefBytesOf(job, start.brief), now });
    for (const w of done.warnings) say(w);
    job.usage.push(...done.records);
    saveJob(job);
    return say(done.message);
  }
  const read = decideUsageRead(start, readTextFile(start.path));
  if (read.kind === 'refuse') fail(read.message);
  for (const w of read.warnings) say(w);
  const slice = decideUsageSlice(start, read, { jobs: listJobs() });
  if (slice.kind === 'refuse') fail(slice.message);
  for (const w of slice.warnings) say(w);
  if (slice.kind === 'nothing') return say(slice.message);
  // The meta file is read only for a subagent, the one case the decision names one.
  const metaBytes = slice.meta ? regularFileBytes(join(dirname(start.path), slice.meta.name), slice.meta.maxBytes) : null;
  const done = decideUsageRecords(start, read, slice, { metaText: metaBytes ? metaBytes.toString('utf8') : null, briefBytes: briefBytesOf(job, slice.brief), root: ROOT, now });
  for (const w of done.warnings) say(w);
  job.usage.push(...done.records);
  saveJob(job);
  say(done.message);
};

// One job's spend, as `status` prints it: lines with nothing to show are left out.
export const usageLines = (job: ListedJob): string[] => usageReportLines(job, cfg.pricing);

// A job id that names one directory under factory/jobs, and nothing above or beside it.
const JOB_DIR_NAME = /^[A-Za-z0-9._-]+$/;

// The size in bytes of each job's brief.md, null when it is missing or not a regular file; by job id, as own keys.
function briefBytes(jobs: readonly Job[]): Record<string, number | null> {
  const ids = jobs.map((j) => j?.id).filter((id): id is string => typeof id === 'string' && JOB_DIR_NAME.test(id) && id !== '.' && id !== '..');
  return Object.fromEntries(ids.map((id) => [id, jobFileSize(id, 'brief.md')]));
}

// The one overspend report status and stats both read.
export const spendReport = (jobs: readonly Job[]): SpendReport => explainSpend(jobs, cfg.pricing, { briefBytes: briefBytes(jobs) });

// One job's overspend verdict, as `status` prints it under its usage; `rules` are those of the report it came from.
export const spendLines = (verdict: SpendVerdict | null | undefined, rules: SpendRules): string[] => spendVerdictLines(verdict, rules);
