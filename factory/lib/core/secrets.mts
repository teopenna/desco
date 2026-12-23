// Secrets in text, and machine paths blanked out of it. A leaf: every stage that sends text out of the factory reads
// it, so it imports no other core module.
import type { SecretHit } from './types.mts';

export const PLACEHOLDER = /example|changeme|change_me|placeholder|your[-_ ]?|xxxx|\*\*\*\*|<[^>]+>|\$\{|process\.env|os\.environ|dummy|redacted|test[-_]?(key|secret|token|password)/i;

export const SECRET_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['private-key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY/],
  ['github-token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['openai-key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['stripe-live-key', /\b[sr]k_live_[A-Za-z0-9]{16,}/],
  ['generic-credential', /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i],
];

/** Finds likely secrets. Never returns the secret itself, only the rule and line number. */
export function scanSecrets(text: unknown): SecretHit[] {
  const hits: SecretHit[] = [];
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    for (const [rule, re] of SECRET_RULES) {
      const m = line.match(re);
      if (!m) continue;
      if (rule === 'generic-credential' && PLACEHOLDER.test(m[0])) continue;
      hits.push({ rule, line: i + 1 });
      break;
    }
  });
  return hits;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text` with each root (longest first; as given, all-`/` and all-`\`; any case) replaced by `<root>`. */
export function blankRoots(text: string, roots: unknown): string {
  const given: unknown[] = Array.isArray(roots) ? roots : [];
  const list = given.filter((r): r is string => typeof r === 'string' && r.length >= 2).sort((a, b) => b.length - a.length);
  let out = text;
  for (const r of list) {
    for (const form of new Set([r, r.replaceAll('\\', '/'), r.replaceAll('/', '\\')])) out = out.replace(new RegExp(escapeRegExp(form), 'gi'), '<root>');
  }
  return out;
}
