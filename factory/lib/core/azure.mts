// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The pure side of the Azure DevOps adapter (factory/lib/azure.mts): its config check, the WIQL it sends, the reading
// of a work item's HTML, the workflow state it moves a work item to, and a pull request with its policy evaluations
// turned into the view decideHostMerge reads (GitHub's field names), so the merge rules are the same on every host.
import { LINE_BREAKERS } from './base.mts';
import type { PullView, RollupCheck } from './types.mts';
import { dig, isPlain, lookup } from './values.mts';

/** The WIQL the Azure DevOps tracker sends. */
export interface AzureQueries {
  ready: string;
  open: string;
  mine: string;
  source: (key: string, state: string) => string;
}

/** A state picked for a work item, or why none could be. */
export type AzureStatePick = { name: string } | { problem: string };

/** One workflow state of a work item type whose name could be read. */
type NamedState = Record<string, unknown> & { name: string };

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_MAX = 100;
const AZURE_KEYS = ['organization', 'project', 'repository', 'trusted', 'workItemType', 'states'];
// The state categories of a closed work item; any other (Proposed, InProgress, Resolved) is open.
export const AZURE_CLOSED_CATEGORIES = ['Completed', 'Removed'];

const shown = (v: unknown): string => JSON.stringify(v ?? null).replace(LINE_BREAKERS, ' ').slice(0, 80);
const oneLine = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= NAME_MAX && v.search(LINE_BREAKERS) < 0;

/**
 * Problems with the `azure` block a config needs when tracker.type or codeHost.type is azure; `codeHost` says whether
 * the repository is needed too. Never throws for a JSON value.
 */
export function azureConfigProblems(cfg: unknown, { codeHost = false }: { codeHost?: boolean } = {}): string[] {
  const azure = isPlain(cfg) ? cfg.azure : undefined;
  if (!isPlain(azure)) return ['azure must be an object with organization and project when tracker.type or codeHost.type is azure.'];
  const problems: string[] = [];
  let url: URL | null = null;
  try { url = typeof azure.organization === 'string' ? new URL(azure.organization) : null; } catch { url = null; }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    // A URL that carries a user or password is not echoed: it may hold a credential.
    const value = url && (url.username || url.password) ? 'a URL with a user or password' : shown(azure.organization);
    problems.push(`azure.organization must be the organization's https address, such as https://dev.azure.com/acme, with no user, password, query or fragment (it is ${value}).`);
  }
  if (!oneLine(azure.project)) problems.push(`azure.project must be the project's name (it is ${shown(azure.project)}).`);
  if (codeHost && !oneLine(azure.repository)) problems.push(`azure.repository must be the repository's name when codeHost.type is azure (it is ${shown(azure.repository)}).`);
  if (azure.repository !== undefined && !codeHost && !oneLine(azure.repository)) problems.push(`azure.repository must be a repository name (it is ${shown(azure.repository)}).`);
  if (azure.trusted !== undefined && !(Array.isArray(azure.trusted) && azure.trusted.every((id) => typeof id === 'string' && GUID.test(id)))) {
    problems.push(`azure.trusted must be a list of Azure DevOps user ids, such as ["6f1c7b5e-0d2a-4c3b-9e8f-1a2b3c4d5e6f"] (it is ${shown(azure.trusted)}).`);
  }
  if (azure.workItemType !== undefined && azure.workItemType !== null && !oneLine(azure.workItemType)) {
    problems.push(`azure.workItemType must be null or a work item type name of at most ${NAME_MAX} characters (it is ${shown(azure.workItemType)}).`);
  }
  if (azure.states !== undefined) {
    const s = azure.states;
    const ok = isPlain(s) && Object.keys(s).every((k) => ['reopen', 'done'].includes(k)) && Object.values(s).every((v) => v === null || oneLine(v));
    if (!ok) problems.push(`azure.states must be an object with reopen and done, each null or a state name of at most ${NAME_MAX} characters (it is ${shown(s)}).`);
  }
  for (const key of Object.keys(azure)) {
    if (!AZURE_KEYS.includes(key)) problems.push(`azure has an unknown key ${shown(key)}; it takes ${AZURE_KEYS.join(', ')}. The account comes from FACTORY_AZURE_TOKEN.`);
  }
  return problems;
}

/** A WIQL string literal: single-quoted, with single quotes doubled. */
export const wiqlString = (s: unknown): string => `'${String(s).replace(/'/g, "''")}'`;

/**
 * The WIQL the tracker sends: `ready` (open work items tagged with the label), `open` (every open work item) and
 * `source(key, state)` (work items whose description holds the key's words; the caller checks the exact line).
 * `closed` is the list of state names in a closed category, read from the project's work item types.
 */
export function azureQueries(label: string, closed: readonly string[]): AzureQueries {
  const base = 'SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project';
  const notClosed = closed.length ? ` AND [System.State] NOT IN (${closed.map(wiqlString).join(', ')})` : '';
  return {
    ready: `${base} AND [System.Tags] CONTAINS ${wiqlString(label)}${notClosed} ORDER BY [System.Id] ASC`,
    open: `${base}${notClosed} ORDER BY [System.Id] ASC`,
    mine: `${base} AND [System.AssignedTo] = @me${notClosed} ORDER BY [System.Id] ASC`,
    source: (key: string, state: string): string => `${base} AND [System.Description] CONTAINS WORDS ${wiqlString(key)}${state === 'open' ? notClosed : ''} ORDER BY [System.Id] ASC`,
  };
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const HTML_START = /^\s*<(div|p|br|ul|ol|li|h[1-6]|span|table|pre|b|i|u|strong|em|a|img|blockquote|code)\b/i;

/**
 * A work item's description or comment as plain text. Markdown (as the factory writes it, or as format or
 * multilineFieldsFormat says) is kept as it is; HTML, as the web editor writes it, loses its tags, keeps one line per
 * block and has its entities decoded. Anything that is not a string is ''.
 */
export function azureText(value: unknown, format: unknown = null): string {
  if (typeof value !== 'string') return '';
  const markdown = typeof format === 'string' ? format.toLowerCase() === 'markdown' : !HTML_START.test(value);
  if (markdown) return value.replace(/\r\n/g, '\n').trimEnd();
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|pre|blockquote|tr)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m: string, e: string): string => {
      if (e[0] !== '#') return lookup(ENTITIES, e.toLowerCase()) ?? m;
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    .split('\n').map((l) => l.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The state to move a work item to: the one named (ignoring case), or else the first in `category` (Completed to
 * finish, Proposed to reopen), from the states of its type. `{ name }`, or `{ problem }` naming what there is.
 */
export function pickAzureState(states: unknown, { name, category }: { name?: unknown; category?: string }): AzureStatePick {
  const list: NamedState[] = Array.isArray(states) ? states.filter((s): s is NamedState => isPlain(s) && typeof s.name === 'string') : [];
  const available = list.length ? list.map((s) => JSON.stringify(s.name)).join(', ') : 'none';
  if (typeof name === 'string') {
    const hit = list.find((s) => s.name === name) ?? list.find((s) => s.name.toLowerCase() === name.toLowerCase());
    return hit ? { name: hit.name } : { problem: `The work item type has no state named ${JSON.stringify(name)} (available: ${available}).` };
  }
  const hit = list.find((s) => s.category === category);
  return hit ? { name: hit.name } : { problem: `The work item type has no state in the ${category} category (available: ${available}).` };
}

// Policy types that stand for review, as GitHub's reviewDecision does, rather than for a check.
const REVIEW_POLICY = /reviewer/i;
const CHECK_POLICY = /^(build|status)$/i;
const POLICY_RUNNING = ['queued', 'running'];

/** A blocking policy evaluation as one rollup entry: approved is green, queued or running is running, anything else red. */
function policyCheck(e: Record<string, unknown>): RollupCheck {
  const type = dig(e, 'configuration', 'type', 'displayName');
  const name = String(dig(e, 'context', 'buildDefinitionName') ?? dig(e, 'configuration', 'settings', 'displayName') ?? type ?? 'a policy').slice(0, 100);
  if (e.status === 'approved') return { name, status: 'COMPLETED', conclusion: 'SUCCESS' };
  if (typeof e.status === 'string' && POLICY_RUNNING.includes(e.status) && CHECK_POLICY.test(String(type ?? ''))) return { name, status: 'IN_PROGRESS' };
  return { name, status: 'COMPLETED', conclusion: String(e.status ?? 'unknown').toUpperCase() };
}

/**
 * An Azure Repos pull request (GET .../pullrequests/{id}) and its policy evaluations (GET _apis/policy/evaluations) as
 * the view decideHostMerge reads; null when `pr` is not an object. Only enabled, blocking policies count: a reviewer
 * policy not yet met is a required review, a reviewer's reject vote is changes requested, and the rest (builds, status
 * checks, comment and work item rules) are checks that pass once approved. A status it does not know blocks.
 */
export function azurePullView(pr: unknown, evaluations: unknown): PullView | null {
  if (!isPlain(pr)) return null;
  const state = lookup({ active: 'OPEN', completed: 'MERGED', abandoned: 'CLOSED' }, pr.status) ?? '';
  const blocking: Record<string, unknown>[] = (Array.isArray(evaluations) ? evaluations : [])
    .filter((e): e is Record<string, unknown> => isPlain(e) && dig(e, 'configuration', 'isBlocking') === true && dig(e, 'configuration', 'isEnabled') !== false && e.status !== 'notApplicable');
  const reviews = blocking.filter((e) => REVIEW_POLICY.test(String(dig(e, 'configuration', 'type', 'displayName') ?? '')));
  const checks = blocking.filter((e) => !reviews.includes(e)).map(policyCheck);
  const rejected = Array.isArray(pr.reviewers) && pr.reviewers.some((r) => isPlain(r) && r.vote === -10);
  let reviewDecision = '';
  if (rejected) reviewDecision = 'CHANGES_REQUESTED';
  else if (reviews.some((e) => e.status !== 'approved')) reviewDecision = 'REVIEW_REQUIRED';
  const conflict = pr.mergeStatus === 'conflicts';
  const commit = dig(pr, 'lastMergeSourceCommit', 'commitId');
  const unmet = reviewDecision !== '' || checks.some((c) => c.conclusion !== 'SUCCESS');
  let status = 'BLOCKED';
  if (pr.isDraft === true) status = 'DRAFT';
  else if (conflict) status = 'DIRTY';
  else if (unmet) status = 'BLOCKED';
  else if (pr.mergeStatus === 'succeeded') status = 'CLEAN';
  else if (pr.mergeStatus === 'queued' || pr.mergeStatus === 'notSet' || pr.mergeStatus === undefined) status = 'UNKNOWN';
  return {
    state,
    headRefOid: typeof commit === 'string' ? commit : null,
    mergeable: conflict ? 'CONFLICTING' : 'MERGEABLE',
    mergeStateStatus: status,
    reviewDecision,
    statusCheckRollup: checks,
  };
}
