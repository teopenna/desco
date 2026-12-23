// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The pure side of the Jira tracker adapter (factory/lib/jira.mts): its config check, the JQL it sends, and the
// reading of Atlassian Document Format (ADF), the rich-text JSON Jira Cloud's REST v3 returns for a description.
import { LINE_BREAKERS } from './base.mts';
import { isPlain, isWhole } from './values.mts';

/** A node of an Atlassian Document Format document as Jira sent it: read field by field, nothing assumed. */
type AdfIn = Record<string, unknown>;

/** A mark on an ADF text node the factory writes. */
type AdfMark = { type: 'code' | 'strong' } | { type: 'link'; attrs: { href: string } };

/** A node of an ADF document the factory writes. */
export interface AdfNode {
  type: string;
  text?: string;
  marks?: AdfMark[];
  attrs?: Record<string, string | number>;
  content?: AdfNode[];
}

/** An ADF document the factory writes. */
export interface AdfDoc {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

/** The JQL the Jira tracker sends. */
export interface JiraQueries {
  ready: string;
  open: string;
  mine: string;
  source: (key: string, state: string) => string;
}

/** What was picked from a list Jira offered, or why nothing could be. */
export type JiraPick = { id: string; name: string } | { problem: string };

/** One entry of a list Jira offered whose name could be read. */
type Named = Record<string, unknown> & { name: string };

const PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/;
// A Jira Cloud account id: 24 hex characters, or a numeric prefix, a colon and a UUID (712020:...).
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const JQL_MAX = 1000;
const TRANSITION_MAX = 100;
const ORDER_BY = /\border\s+by\b/i;

/**
 * What is wrong with `tracker.jira` for tracker.type jira: { baseUrl, project, jql? }. baseUrl is the site's https
 * address with no user, password, query or fragment, so no credential can sit in the config; project is a Jira project
 * key; jql, when set, replaces the default filter for ready tickets and may not sort (the adapter adds ORDER BY);
 * trusted lists the account ids whose ticket comments the factory acts on (trustedComment); transitions names the
 * workflow transitions to reopen a ticket and to finish it ({ reopen?, done? }, pickTransition); issueType and
 * subtaskType name the issue types new tickets are filed as (pickIssueType). [] when usable.
 */
export function jiraConfigProblems(tracker: unknown): string[] {
  const jira = isPlain(tracker) ? tracker.jira : undefined;
  if (!isPlain(jira)) return ['tracker.jira must be an object with baseUrl and project when tracker.type is jira.'];
  const problems: string[] = [];
  const shown = (v: unknown): string => JSON.stringify(v ?? null).replace(LINE_BREAKERS, ' ').slice(0, 80);
  let url: URL | null = null;
  try { url = typeof jira.baseUrl === 'string' ? new URL(jira.baseUrl) : null; } catch { url = null; }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    // A URL that carries a user or password is not echoed: it may hold a credential.
    const value = url && (url.username || url.password) ? 'a URL with a user or password' : shown(jira.baseUrl);
    problems.push(`tracker.jira.baseUrl must be the site's https address, such as https://example.atlassian.net, with no user, password, query or fragment (it is ${value}).`);
  }
  if (typeof jira.project !== 'string' || !PROJECT_KEY.test(jira.project)) {
    problems.push(`tracker.jira.project must be a Jira project key such as PROJ (it is ${shown(jira.project)}).`);
  }
  if (jira.jql !== undefined && jira.jql !== null) {
    const ok = typeof jira.jql === 'string' && jira.jql.trim() && jira.jql.length <= JQL_MAX && jira.jql.search(LINE_BREAKERS) < 0 && !ORDER_BY.test(jira.jql);
    if (!ok) problems.push(`tracker.jira.jql must be null or one line of JQL of at most ${JQL_MAX} characters, without ORDER BY (it is ${shown(jira.jql)}).`);
  }
  if (jira.trusted !== undefined && !(Array.isArray(jira.trusted) && jira.trusted.every((id) => typeof id === 'string' && ACCOUNT_ID.test(id)))) {
    problems.push(`tracker.jira.trusted must be a list of Jira account ids, such as ["5b10ac8d82e05b22cc7d4ef5"] (it is ${shown(jira.trusted)}).`);
  }
  if (jira.transitions !== undefined) {
    const t = jira.transitions;
    const ok = isPlain(t) && Object.keys(t).every((k) => ['reopen', 'done'].includes(k))
      && Object.values(t).every((v) => v === null || (typeof v === 'string' && v.trim() && v.length <= TRANSITION_MAX && v.search(LINE_BREAKERS) < 0));
    if (!ok) problems.push(`tracker.jira.transitions must be an object with reopen and done, each null or a transition name of at most ${TRANSITION_MAX} characters (it is ${shown(t)}).`);
  }
  for (const key of ['issueType', 'subtaskType']) {
    const v = jira[key];
    if (v !== undefined && v !== null && !(typeof v === 'string' && v.trim() && v.length <= TRANSITION_MAX && v.search(LINE_BREAKERS) < 0)) {
      problems.push(`tracker.jira.${key} must be null or an issue type name of at most ${TRANSITION_MAX} characters (it is ${shown(v)}).`);
    }
  }
  for (const key of Object.keys(jira)) {
    if (!['baseUrl', 'project', 'jql', 'trusted', 'transitions', 'issueType', 'subtaskType'].includes(key)) problems.push(`tracker.jira has an unknown key ${shown(key)}; it takes baseUrl, project, jql, trusted, transitions, issueType and subtaskType. The account comes from FACTORY_JIRA_EMAIL and FACTORY_JIRA_TOKEN.`);
  }
  return problems;
}

/** A JQL string literal: double-quoted, with backslashes and double quotes escaped. */
export const jqlString = (s: unknown): string => `"${String(s).replace(/[\\"]/g, (c) => `\\${c}`)}"`;

const SOURCE_STATES = new Map([['open', ' AND statusCategory != Done'], ['closed', ' AND statusCategory = Done'], ['all', '']]);

/**
 * The JQL the adapter sends, for a checked `tracker.jira` and the factory label. Open means a status outside the Done
 * category. Tickets come oldest key first, so the queue reads them in a stable order.
 */
export function jiraQueries({ project, jql = null }: { project: string; jql?: string | null }, label: string): JiraQueries {
  const scope = `project = ${jqlString(project)}`;
  const filter = jql ? `(${jql})` : `${scope} AND labels = ${jqlString(label)}`;
  return {
    ready: `${filter} AND statusCategory != Done ORDER BY key ASC`,
    open: `${scope} AND statusCategory != Done ORDER BY key ASC`,
    mine: `${scope} AND assignee = currentUser() AND statusCategory != Done ORDER BY key ASC`,
    // Jira's text search matches words, not lines, so the adapter keeps only tickets whose body holds the exact line.
    source: (key: string, state: string): string => `${scope} AND text ~ ${jqlString(`"Factory-Source: ${key}"`)}${SOURCE_STATES.get(state) ?? ''} ORDER BY key ASC`,
  };
}

const ADF_DEPTH = 64;

/**
 * An ADF document as markdown-like plain text: paragraphs and blocks apart by a blank line, a hard break as a line
 * break, headings, lists, quotes, code blocks and tables in markdown form, and a mention, emoji, date, status or link
 * card as its text, with inline code and bold in markdown. Media and anything unknown without content read as nothing. A string is returned as it is (Jira
 * Server's REST v2 returns wiki text), anything else as ''. Enough for a ticket's words and a `Factory-Source:` line to
 * survive; other marks, such as links, are dropped. Never throws: nesting past 64 levels is cut off.
 */
export function adfToText(doc: unknown): string {
  if (typeof doc === 'string') return doc;
  try {
    return isPlain(doc) ? block(doc, 0).trim() : '';
  } catch {
    return '';
  }
}

// Inline code and bold come back in markdown, so a comment the factory posted (markdownToAdf) reads as it was written,
// and its own `**Factory** (job `id`)` prefix is recognised. Other marks are dropped.
function marked(node: AdfIn, text: string): string {
  const marks: unknown[] = Array.isArray(node.marks) ? node.marks.filter(isPlain).map((m) => m.type) : [];
  if (marks.includes('code')) return `\`${text}\``;
  return marks.includes('strong') ? `**${text}**` : text;
}

const kids = (node: AdfIn): AdfIn[] => (Array.isArray(node.content) ? node.content.filter(isPlain) : []);
const attr = (node: AdfIn, key: string): string => {
  const value = isPlain(node.attrs) ? node.attrs[key] : undefined;
  return typeof value === 'string' ? value : '';
};
/** A whole-number attribute of a node, or null. */
const wholeAttr = (node: AdfIn, key: string): number | null => {
  const value = isPlain(node.attrs) ? node.attrs[key] : undefined;
  return isWhole(value) ? value : null;
};

function inline(node: AdfIn, depth: number): string {
  if (depth > ADF_DEPTH) return '';
  switch (node.type) {
    case 'text': return typeof node.text === 'string' ? marked(node, node.text) : '';
    case 'hardBreak': return '\n';
    case 'mention': case 'status': return attr(node, 'text');
    case 'emoji': return attr(node, 'text') || attr(node, 'shortName');
    case 'inlineCard': return attr(node, 'url');
    case 'date': return attr(node, 'timestamp');
    default: return kids(node).map((k) => inline(k, depth + 1)).join('');
  }
}

const blocks = (node: AdfIn, depth: number, sep = '\n\n'): string => kids(node).map((k) => block(k, depth + 1)).filter((s) => s !== '').join(sep);
const indent = (text: string, first: string, rest: string): string => text.split('\n').map((l, i) => (i === 0 ? first : rest) + l).join('\n');

function block(node: AdfIn, depth: number): string {
  if (depth > ADF_DEPTH) return '';
  switch (node.type) {
    case 'paragraph': return inline(node, depth);
    case 'heading': {
      const level = Math.min(Math.max(wholeAttr(node, 'level') ?? 1, 1), 6);
      return `${'#'.repeat(level)} ${inline(node, depth)}`;
    }
    case 'bulletList': return kids(node).map((k) => indent(blocks(k, depth + 1, '\n'), '- ', '  ')).join('\n');
    case 'orderedList': {
      const start = wholeAttr(node, 'order') ?? 1;
      return kids(node).map((k, i) => indent(blocks(k, depth + 1, '\n'), `${start + i}. `, '   ')).join('\n');
    }
    case 'blockquote': return indent(blocks(node, depth), '> ', '> ');
    case 'codeBlock': return `\`\`\`${attr(node, 'language')}\n${kids(node).map((k) => inline(k, depth + 1)).join('')}\n\`\`\``;
    case 'rule': return '---';
    case 'table': return kids(node).map((row) => `| ${kids(row).map((cell) => blocks(cell, depth + 2, ' ').replace(/\n/g, ' ')).join(' | ')} |`).join('\n');
    case 'media': case 'mediaSingle': case 'mediaGroup': return '';
    default: return kids(node).some((k) => typeof k.type === 'string' && ['text', 'hardBreak', 'mention', 'emoji', 'inlineCard', 'date', 'status'].includes(k.type)) ? inline(node, depth) : blocks(node, depth);
  }
}

/**
 * Does the factory act on this ticket comment ({ author, role })? On Jira, only when the author's account id is in
 * tracker.jira.trusted: Jira has no role a comment carries, so with no list no comment is trusted, and the factory
 * never acts on a stranger's /factory approve. On Azure DevOps, likewise, only when the author's user id is in
 * azure.trusted (compared ignoring case, as Azure prints GUIDs either way). On any other tracker, when tracker.trusted holds the comment's role
 * (GitHub's author association). Never throws.
 */
export function trustedComment(comment: unknown, cfg: unknown): boolean {
  if (!isPlain(comment) || !isPlain(cfg) || !isPlain(cfg.tracker)) return false;
  if (cfg.tracker.type === 'jira') {
    const list = isPlain(cfg.tracker.jira) ? cfg.tracker.jira.trusted : undefined;
    return Array.isArray(list) && typeof comment.author === 'string' && list.includes(comment.author);
  }
  if (cfg.tracker.type === 'azure') {
    const list = isPlain(cfg.azure) ? cfg.azure.trusted : undefined;
    const author = comment.author;
    return Array.isArray(list) && typeof author === 'string' && list.some((id) => typeof id === 'string' && id.toLowerCase() === author.toLowerCase());
  }
  return Array.isArray(cfg.tracker.trusted) && typeof comment.role === 'string' && cfg.tracker.trusted.includes(comment.role);
}

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/g;

/** One line of markdown as ADF text nodes: `code`, **strong** and [text](https link) marked, the rest plain. */
function inlineNodes(line: string): AdfNode[] {
  const out: AdfNode[] = [];
  let at = 0;
  for (const m of line.matchAll(INLINE)) {
    if (m.index > at) out.push({ type: 'text', text: line.slice(at, m.index) });
    if (m[1]) out.push({ type: 'text', text: m[1].slice(1, -1), marks: [{ type: 'code' }] });
    else if (m[2]) out.push({ type: 'text', text: m[2].slice(2, -2), marks: [{ type: 'strong' }] });
    else {
      // INLINE's third alternative matched, so this pattern, which is looser, matches too.
      const link = /^\[([^\]]+)\]\((.+)\)$/.exec(m[3] ?? '');
      out.push({ type: 'text', text: link?.[1] ?? '', marks: [{ type: 'link', attrs: { href: link?.[2] ?? '' } }] });
    }
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ type: 'text', text: line.slice(at) });
  return out;
}

/** Lines of one paragraph as ADF inline content, a hard break between lines. */
const paragraphOf = (lines: readonly string[]): AdfNode => ({ type: 'paragraph', content: lines.flatMap((l, i): AdfNode[] => [...(i ? [{ type: 'hardBreak' }] : []), ...inlineNodes(l)]) });

const BULLET = /^[-*] (.*)$/;
const NUMBERED = /^(\d+)\. (.*)$/;
const HEADING = /^(#{1,6}) (.*)$/;

/**
 * The factory's markdown comment as an ADF document Jira Cloud accepts: paragraphs (lines joined by hard breaks),
 * headings, bullet and numbered lists, quotes, fenced code blocks and rules, with inline code, bold and https links
 * marked. Anything else is kept as plain text. An empty body gives one empty paragraph. Never throws for a string.
 */
export function markdownToAdf(markdown: unknown): AdfDoc {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  // The line at `at`, or '' past the end; every loop below stops at the end first.
  const lineAt = (at: number): string => lines[at] ?? '';
  const content: AdfNode[] = [];
  let para: string[] = [];
  const flush = (): void => { if (para.length) content.push(paragraphOf(para)); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lineAt(i);
    const fence = /^```(\S*)\s*$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lineAt(i)); i++) code.push(lineAt(i));
      content.push({ type: 'codeBlock', ...(fence[1] ? { attrs: { language: fence[1] } } : {}), content: code.length ? [{ type: 'text', text: code.join('\n') }] : [] });
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const list = BULLET.test(line) ? 'bulletList' : NUMBERED.test(line) ? 'orderedList' : null;
    if (list) {
      flush();
      const re = list === 'bulletList' ? BULLET : NUMBERED;
      const items: AdfNode[] = [];
      for (; i < lines.length && re.test(lineAt(i)); i++) items.push({ type: 'listItem', content: [paragraphOf([re.exec(lineAt(i))?.at(-1) ?? ''])] });
      i--;
      content.push({ type: list, ...(list === 'orderedList' ? { attrs: { order: Number(NUMBERED.exec(line)?.[1]) } } : {}), content: items });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) { flush(); content.push({ type: 'heading', attrs: { level: (heading[1] ?? '').length }, content: inlineNodes(heading[2] ?? '') }); continue; }
    if (/^---+\s*$/.test(line)) { flush(); content.push({ type: 'rule' }); continue; }
    if (line.startsWith('> ')) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && lineAt(i).startsWith('> '); i++) quoted.push(lineAt(i).slice(2));
      i--;
      content.push({ type: 'blockquote', content: [paragraphOf(quoted)] });
      continue;
    }
    para.push(line);
  }
  flush();
  return { type: 'doc', version: 1, content: content.length ? content : [{ type: 'paragraph', content: [] }] };
}

/**
 * The workflow transition to send, from the ones Jira offers an issue now (GET .../transitions: [{ id, name, to }]).
 * With a configured `name`, the one whose name matches it, compared after trimming and ignoring letter case (Jira shows
 * names as the workflow's author typed them; an exact match wins over one that differs only in case). With no name, the
 * first that leads to a status in the Done category when `toDone`, else the first that leads outside it. Returns
 * { id, name }, or { problem } naming what was wanted and every transition available. Never throws.
 */
export function pickTransition(available: unknown, { name = null, toDone = false }: { name?: unknown; toDone?: boolean } = {}): JiraPick {
  const list: Named[] = (Array.isArray(available) ? available : []).filter((t): t is Named => isPlain(t) && (typeof t.id === 'string' || isWhole(t.id)) && typeof t.name === 'string');
  const names = list.length ? list.map((t) => JSON.stringify(t.name)).join(', ') : 'none';
  const wanted = typeof name === 'string' && name.trim() ? name.trim() : null;
  let hit: Named | undefined;
  if (wanted) {
    hit = list.find((t) => t.name.trim() === wanted) ?? list.find((t) => t.name.trim().toLowerCase() === wanted.toLowerCase());
  } else {
    const category = (t: Named): unknown => (isPlain(t.to) && isPlain(t.to.statusCategory) ? t.to.statusCategory.key : null);
    hit = list.find((t) => (category(t) === 'done') === toDone && category(t) !== null);
  }
  if (hit) return { id: String(hit.id), name: hit.name };
  const what = wanted ? `named ${JSON.stringify(wanted)}` : `to a status ${toDone ? 'in' : 'outside'} the Done category`;
  return { problem: `No Jira transition ${what} is available for this issue (available: ${names}).` };
}

/**
 * The issue type a new ticket is filed as, from the project's types (GET .../createmeta/<project>/issuetypes:
 * [{ id, name, subtask }]). With a configured `name`, the type of that name (ignoring case) whose subtask flag matches
 * `subtask`. With none, a sub-task's first sub-task type, whatever the project calls it (Subtask, Sub-task), and a
 * plain ticket's Task when the project has one, else its first type that is not a sub-task. Returns { id, name } or
 * { problem } naming what was wanted and the types available. Never throws.
 */
export function pickIssueType(types: unknown, { name = null, subtask = false }: { name?: unknown; subtask?: boolean } = {}): JiraPick {
  const list: (Named & { id: string })[] = (Array.isArray(types) ? types : []).filter((t): t is Named & { id: string } => isPlain(t) && typeof t.id === 'string' && typeof t.name === 'string' && (t.subtask === true) === subtask);
  const wanted = typeof name === 'string' && name.trim() ? name.trim().toLowerCase() : null;
  const hit = wanted ? list.find((t) => t.name.trim().toLowerCase() === wanted) : (subtask ? list[0] : list.find((t) => t.name === 'Task') ?? list[0]);
  if (hit) return { id: hit.id, name: hit.name };
  const kind = subtask ? 'sub-task type' : 'issue type';
  const names = list.length ? list.map((t) => JSON.stringify(t.name)).join(', ') : 'none';
  return { problem: `The Jira project has no ${kind}${typeof name === 'string' && wanted ? ` named ${JSON.stringify(name.trim())}` : ''} (available: ${names}).` };
}
