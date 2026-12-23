// One REST request, run by rest.mts as a child process so the tracker and code host interfaces stay synchronous without
// an npm dependency: reads { method, url, body, contentType, auth: { user, token } } as JSON on stdin, where user and
// token name FACTORY_ environment variables (user may be null, as an Azure DevOps token has none), sends it with built-in
// fetch and basic auth from those variables, and prints one JSON line on stdout: { status, body } with body parsed when
// it is JSON, or { error } when no answer came. It never prints the account, and it refuses redirects, so the
// credentials go only to the configured site.
import { readFileSync } from 'node:fs';
import { dig } from './core/values.mts';

const TIMEOUT_MS = 30_000;
const BODY_MAX = 2000;

const print = (value: unknown): void => void process.stdout.write(`${JSON.stringify(value)}\n`);

let req: unknown;
try {
  req = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  print({ error: 'the request was not JSON' });
  process.exit(0);
}

// Only the factory's own variables can be named, so a request cannot read any other secret from the environment.
const variable = (name: unknown): string => (typeof name === 'string' && name.startsWith('FACTORY_') ? process.env[name] ?? '' : '');
const account = Buffer.from(`${variable(dig(req, 'auth', 'user'))}:${variable(dig(req, 'auth', 'token'))}`).toString('base64');
const headers: Record<string, string> = { Authorization: `Basic ${account}`, Accept: 'application/json' };
const body = dig(req, 'body');
const contentType = dig(req, 'contentType');
if (body !== undefined) headers['Content-Type'] = typeof contentType === 'string' ? contentType : 'application/json';
// fetch reads a URL and a method that are not strings as their text, as String() does.
const method = dig(req, 'method');

try {
  const res = await fetch(String(dig(req, 'url')), {
    method: method === undefined ? undefined : String(method),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let answer: unknown;
  try { answer = text ? JSON.parse(text) : null; } catch { answer = text.slice(0, BODY_MAX); }
  print({ status: res.status, body: answer });
} catch (e) {
  // Only a code or a name: a network error's message can repeat the URL, and nothing here may repeat a header.
  print({ error: String(dig(e, 'cause', 'code') ?? (dig(e, 'name') === 'TimeoutError' ? 'timed out' : 'network error')) });
}
