import type { AuditEntry } from './audit.js';
import type { TokenSummary } from './tokens.js';

/**
 * The token list as the settings page shows it: a row per token, with its scopes. It never shows a secret, which
 * is shown once, when the token is created (SECURITY.md, rule 1).
 */
export function renderTokens(tokens: readonly TokenSummary[]): string {
  if (tokens.length === 0) {
    return 'No tokens yet.';
  }
  return tokens
    .map((token) =>
      [
        token.name.padEnd(24),
        `…${token.hint}`,
        token.scopes === null ? 'all of its user’s permissions' : token.scopes.join(' '),
        `created ${token.createdAt.slice(0, 10)}`,
        token.lastUsedAt === null ? 'never used' : `used ${token.lastUsedAt.slice(0, 10)}`,
        token.revoked ? 'revoked' : 'active',
      ].join('  '),
    )
    .join('\n');
}

/** The audit log as text, oldest first. */
export function renderAudit(entries: readonly AuditEntry[]): string {
  return entries
    .map((entry) => `${entry.at}  ${entry.actor.padEnd(12)}${entry.action.padEnd(18)}${entry.target}  ${entry.detail}`.trimEnd())
    .join('\n');
}
