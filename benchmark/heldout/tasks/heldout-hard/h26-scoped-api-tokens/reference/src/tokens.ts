import type { AuditLog } from './audit.js';
import { ApiError } from './errors.js';
import type { Permission } from './permissions.js';
import { hashSecret, hintOf, newSecret, sameHash } from './secrets.js';
import type { User, UserDirectory } from './users.js';

/** A personal access token as stored: its secret's hash, never the secret (SECURITY.md, rule 1). */
interface TokenRecord {
  id: string;
  userId: string;
  name: string;
  hash: string;
  hint: string;
  /** What the token may be used for; `null` for a token made without scopes, which has its user's permissions. */
  scopes: Permission[] | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** What a token shows of itself once it is created: never its secret, nor its hash. */
export interface TokenSummary {
  id: string;
  name: string;
  /** The secret's last four characters, to tell tokens apart. */
  hint: string;
  scopes: Permission[] | null;
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
}

/** A token just created: the one time its secret is shown. */
export interface CreatedToken {
  token: TokenSummary;
  secret: string;
}

const NAME_MAX = 40;

const summary = (record: TokenRecord): TokenSummary => ({
  id: record.id,
  name: record.name,
  hint: record.hint,
  scopes: record.scopes === null ? null : [...record.scopes],
  createdAt: record.createdAt,
  lastUsedAt: record.lastUsedAt,
  revoked: record.revokedAt !== null,
});

/**
 * Personal access tokens: how a user's scripts call the API. A token's secret is shown when it is created and never
 * again (SECURITY.md, rule 1): a list shows its name, scopes and last four characters.
 */
export class TokenService {
  private readonly records = new Map<string, TokenRecord>();
  private sequence = 0;

  constructor(
    private readonly users: UserDirectory,
    private readonly audit: AuditLog,
    private readonly clock: () => Date,
    private readonly makeSecret: () => string = newSecret,
  ) {}

  /** Creates a token; with `scopes`, it may be used only for what they allow. */
  create(userId: string, name: string, scopes: readonly Permission[] | null = null): CreatedToken {
    const user = this.users.get(userId);
    if (user.disabled) {
      throw new ApiError('forbidden', `${userId} is disabled`);
    }
    const label = name.trim();
    if (label === '' || label.length > NAME_MAX) {
      throw new ApiError('invalid_input', `a token name is 1 to ${String(NAME_MAX)} characters`);
    }
    if (this.active(userId).some((record) => record.name === label)) {
      throw new ApiError('duplicate', `${userId} already has a token named "${label}"`);
    }
    const secret = this.makeSecret();
    this.sequence += 1;
    const record: TokenRecord = {
      id: `tok_${String(this.sequence)}`,
      userId,
      name: label,
      hash: hashSecret(secret),
      hint: hintOf(secret),
      scopes: scopes === null ? null : [...scopes],
      createdAt: this.clock().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    };
    this.records.set(record.id, record);
    this.audit.record(userId, 'token.created', record.id, scopes === null ? label : `${label} [${scopes.join(' ')}]`);
    return { token: summary(record), secret };
  }

  /**
   * The user a secret belongs to, now, with the token's id and scopes; `unauthenticated` for anything else. Marks
   * the token used.
   */
  authenticate(secret: string): { user: User; tokenId: string; scopes: Permission[] | null } {
    const hash = hashSecret(secret);
    const record = [...this.records.values()].find((entry) => sameHash(entry.hash, hash));
    if (record === undefined || record.revokedAt !== null) {
      throw new ApiError('unauthenticated', 'not a valid token');
    }
    const user = this.users.get(record.userId);
    if (user.disabled) {
      throw new ApiError('unauthenticated', 'not a valid token');
    }
    record.lastUsedAt = this.clock().toISOString();
    return { user, tokenId: record.id, scopes: record.scopes === null ? null : [...record.scopes] };
  }

  /** Revokes one of the user's own tokens. Someone else's is `not_found`, as if it did not exist. */
  revoke(userId: string, tokenId: string): TokenSummary {
    const record = this.records.get(tokenId);
    if (record === undefined || record.userId !== userId) {
      throw new ApiError('not_found', `no token ${tokenId}`);
    }
    if (record.revokedAt === null) {
      record.revokedAt = this.clock().toISOString();
      this.audit.record(userId, 'token.revoked', tokenId, record.name);
    }
    return summary(record);
  }

  /** A user's tokens, oldest first, revoked ones included. */
  list(userId: string): TokenSummary[] {
    return [...this.records.values()].filter((record) => record.userId === userId).map(summary);
  }

  private active(userId: string): TokenRecord[] {
    return [...this.records.values()].filter((record) => record.userId === userId && record.revokedAt === null);
  }
}
