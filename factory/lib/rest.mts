// The REST client of the adapters that speak HTTP themselves (Jira, Azure DevOps). Each request runs rest-request.mts
// as a child process through execFileSync, so the interfaces stay synchronous like gh's; a stub variable (FACTORY_JIRA,
// FACTORY_AZURE) names a Node script that stands in for it, so tests play the service on every OS. The account is read
// only from the environment variables the adapter names, and no message repeats it.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dig, isWhole } from './core/values.mts';
import { HostError } from './hosts.mts';

const REQUEST = fileURLToPath(new URL('./rest-request.mts', import.meta.url));

/** The environment a client reads its account and stub from, and runs the request in. */
export type Env = Record<string, string | undefined>;

/** Throws a HostError with this text, cleaned of the account. */
export type Fail = (text: string) => never;

/** What restClient is given. */
export interface RestSetup {
  /** The service, in messages. */
  name: string;
  base: string;
  env: Env;
  /** The variable of the account's user, or null for a token alone. */
  user: string | null;
  token: string;
  /** The variable naming a stand-in script. */
  stub: string;
  /** The service's own words from an error answer, as ': ...' or ''. */
  detail: (body: unknown) => string;
}

/** A client: whether its account is set, one request, and its failure. */
export interface RestClient {
  enabled: boolean;
  call: (method: string, path: string, body?: unknown, contentType?: string) => unknown;
  fail: Fail;
}

/**
 * A client for `base`: `{ enabled, call, fail }`. name: the service, in messages. user and token: the environment
 * variables of the account (user null for a token alone). stub: the variable naming a stand-in script. detail(body):
 * the service's own words from an error answer, as ': ...' or ''.
 */
export function restClient({ name, base, env, user, token, stub, detail }: RestSetup): RestClient {
  const vars = [user, token].filter((v): v is string => Boolean(v));
  const enabled = vars.every((v) => Boolean(env[v]));
  // Belt and braces: whatever comes back is cleaned of the account before it reaches a message.
  const secrets = vars.map((v) => env[v]).filter((s): s is string => typeof s === 'string' && s !== '');
  const clean = (s: unknown): string => secrets.reduce((text, secret) => text.split(secret).join('[redacted]'), String(s));
  function fail(text: string): never { const msg = clean(text); throw new HostError(msg, msg); }

  /** One request: the parsed body of a 2xx answer, else a HostError naming the method, path and status. */
  function call(method: string, path: string, body?: unknown, contentType?: string): unknown {
    if (!enabled) fail(`${name} is not set up: set ${vars.join(' and ')} in the environment`);
    const what = `${name} ${method} ${path}`;
    const input = JSON.stringify({ method, url: `${base}${path}`, body, contentType, auth: { user: user ?? null, token } });
    let out: string;
    try {
      out = execFileSync(process.execPath, [env[stub] || REQUEST], { input, encoding: 'utf8', env, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      fail(`${what} failed: the request did not run (${String(dig(e, 'code') ?? `exit ${String(dig(e, 'status'))}`)})`);
    }
    let res: unknown;
    try { res = JSON.parse(out); } catch { fail(`${what} failed: no readable answer`); }
    const error = dig(res, 'error');
    if (typeof error === 'string') fail(`${what} failed: ${error}`);
    const status = dig(res, 'status');
    if (!isWhole(status)) fail(`${what} failed: no readable answer`);
    if (status < 200 || status > 299) fail(`${what} failed: HTTP ${status}${detail(dig(res, 'body'))}`);
    return dig(res, 'body');
  }

  return { enabled, call, fail };
}
