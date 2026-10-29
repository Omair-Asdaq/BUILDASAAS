import type { Clock } from '../clock.js';
import { AuthzError } from '../errors.js';
import type { Decision } from '../engine/decision.js';
import { parsePermission, permits } from '../model/permission.js';
import { checkPermissions } from '../model/permission.js';
import type { AuthzService } from '../service.js';

/** An API token: acts for a user, but only within its own permission patterns, until it expires. */
export interface ApiToken {
  readonly id: string;
  readonly user: string;
  readonly permissions: readonly string[];
  readonly expiresAt: number | null;
  revoked: boolean;
}

export type TokenDecision = Decision | { readonly allowed: false; readonly reason: 'token_invalid' | 'token_scope' };

/** Tokens and checks made with them: a check passes only when the token's scope and its user's access both allow it. */
export class TokenStore {
  private readonly tokens = new Map<string, ApiToken>();
  private counter = 0;

  constructor(
    private readonly service: AuthzService,
    private readonly clock: Clock,
  ) {}

  issue(user: string, permissions: readonly string[], ttlMs: number | null = null): ApiToken {
    this.service.policy.directory.user(user);
    if (permissions.length === 0) {
      throw new AuthzError('invalid_request', 'a token needs at least one permission');
    }
    this.counter += 1;
    const token: ApiToken = {
      id: `tok-${this.counter}`,
      user,
      permissions: checkPermissions(permissions),
      expiresAt: ttlMs === null ? null : this.clock.now() + ttlMs,
      revoked: false,
    };
    this.tokens.set(token.id, token);
    return token;
  }

  revoke(id: string): void {
    const token = this.tokens.get(id);
    if (token === undefined) {
      throw new AuthzError('not_found', `no token ${id}`);
    }
    token.revoked = true;
  }

  /** Revokes every token of a user (when they leave, say); returns how many. */
  revokeAll(user: string): number {
    let count = 0;
    for (const token of this.tokens.values()) {
      if (token.user === user && !token.revoked) {
        token.revoked = true;
        count += 1;
      }
    }
    return count;
  }

  private valid(token: ApiToken | undefined): token is ApiToken {
    return token !== undefined && !token.revoked && (token.expiresAt === null || this.clock.now() < token.expiresAt);
  }

  check(tokenId: string, action: string, resource: string): TokenDecision {
    const token = this.tokens.get(tokenId);
    if (!this.valid(token)) {
      return { allowed: false, reason: 'token_invalid' };
    }
    const type = this.service.policy.resources.has(resource) ? this.service.policy.resources.get(resource).type : '';
    if (!token.permissions.map(parsePermission).some((pattern) => permits(pattern, type, action))) {
      return { allowed: false, reason: 'token_scope' };
    }
    return this.service.check(token.user, action, resource);
  }

  list(user?: string): ApiToken[] {
    return [...this.tokens.values()].filter((token) => user === undefined || token.user === user);
  }
}
