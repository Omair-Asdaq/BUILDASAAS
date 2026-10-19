import { ApiError } from './errors.js';
import { allows, roleAllows } from './permissions.js';
import type { Permission } from './permissions.js';
import type { SessionStore } from './sessions.js';
import type { TokenService } from './tokens.js';
import type { User } from './users.js';

/** Who a request is from, and how they signed in. */
export interface Principal {
  user: User;
  via: 'session' | 'token';
  /** The token's id, for a request made with one. */
  tokenId: string | null;
  /** A scoped token's scopes; `null` for a session, or a token made without scopes. */
  scopes: Permission[] | null;
}

const BEARER = /^Bearer (\S+)$/;
const SESSION = /(?:^|;\s*)session=([^;]+)/;

/** The principal of a request: a bearer token, or else the session cookie; `unauthenticated` with neither. */
export function authenticate(
  headers: Readonly<Record<string, string>>,
  tokens: TokenService,
  sessions: SessionStore,
): Principal {
  const authorization = headers.authorization;
  if (authorization !== undefined) {
    const match = BEARER.exec(authorization);
    if (match === null) {
      throw new ApiError('unauthenticated', 'the Authorization header is not a bearer token');
    }
    const { user, tokenId, scopes } = tokens.authenticate(match[1] ?? '');
    return { user, via: 'token', tokenId, scopes };
  }
  const cookie = SESSION.exec(headers.cookie ?? '');
  if (cookie !== null) {
    return { user: sessions.resolve(cookie[1] ?? ''), via: 'session', tokenId: null, scopes: null };
  }
  throw new ApiError('unauthenticated', 'sign in, or send a token');
}

/**
 * Refuses a principal who may not use a permission. The user's role is read at the time of the request, so a
 * change of role applies at once, to sessions and tokens alike (SECURITY.md, rule 2); a scoped token must also
 * hold a scope that allows the permission, ranked as roles are (README, "Permissions"). Scopes narrow what a token
 * does; they never widen it past its user's role.
 */
export function authorize(principal: Principal, needed: Permission): void {
  if (!roleAllows(principal.user.role, needed)) {
    throw new ApiError('forbidden', `${principal.user.id} (${principal.user.role}) may not use ${needed}`);
  }
  if (principal.scopes !== null && !principal.scopes.some((scope) => allows(scope, needed))) {
    throw new ApiError('forbidden', `token ${principal.tokenId ?? ''} has no scope that allows ${needed}`);
  }
}

/** Refuses a request that is not from a session: tokens are managed from one (SECURITY.md, rule 3). */
export function requireSession(principal: Principal): void {
  if (principal.via !== 'session') {
    throw new ApiError('forbidden', 'tokens are managed from a signed-in session, not with a token');
  }
}
