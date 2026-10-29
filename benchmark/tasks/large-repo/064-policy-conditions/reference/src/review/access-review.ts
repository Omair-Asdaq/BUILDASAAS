import type { Clock } from '../clock.js';
import { isActive } from '../model/bindings.js';
import type { Policy } from '../store/policy.js';

export interface ReviewBinding {
  readonly id: string;
  readonly role: string;
  readonly scope: string;
  /** `direct` when the binding names the user; otherwise the group it names. */
  readonly via: string;
  readonly expiresAt: number | null;
  /** Whether it grants only when a condition holds. */
  readonly conditional: boolean;
}

export interface ReviewRow {
  readonly user: string;
  readonly disabled: boolean;
  readonly bindings: readonly ReviewBinding[];
  /** The denies that name the user or one of their groups. */
  readonly denies: readonly string[];
}

export interface AccessReview {
  readonly rows: readonly ReviewRow[];
  /** Bindings that have expired and still sit in the policy. */
  readonly expired: readonly string[];
  /** Roles nothing binds. */
  readonly unusedRoles: readonly string[];
  /** Groups with no members. */
  readonly emptyGroups: readonly string[];
}

/** What a periodic access review looks at: who holds what, and what can be cleaned up. */
export function accessReview(policy: Policy, clock: Clock): AccessReview {
  const now = clock.now();
  const bindings = policy.bindings();
  const rows = policy.directory.users().map((user): ReviewRow => {
    const groups = new Set(policy.directory.groupsOf(user.id));
    const held = bindings
      .filter((binding) => (binding.subject.kind === 'user' ? binding.subject.id === user.id : groups.has(binding.subject.id)))
      .map((binding): ReviewBinding => ({
        id: binding.id,
        role: binding.role,
        scope: binding.scope,
        via: binding.subject.kind === 'user' ? 'direct' : binding.subject.id,
        expiresAt: binding.expiresAt,
        conditional: binding.condition !== null,
      }));
    const denies = policy
      .denies()
      .filter((deny) => (deny.subject.kind === 'user' ? deny.subject.id === user.id : groups.has(deny.subject.id)))
      .map((deny) => deny.id);
    return { user: user.id, disabled: user.disabled, bindings: held, denies };
  });
  const bound = new Set(bindings.map((binding) => binding.role));
  const inherited = new Set(policy.roles.list().flatMap((role) => role.inherits));
  return {
    rows,
    expired: bindings.filter((binding) => !isActive(binding, now)).map((binding) => binding.id),
    unusedRoles: policy.roles
      .list()
      .map((role) => role.name)
      .filter((name) => !bound.has(name) && !inherited.has(name)),
    emptyGroups: policy.directory
      .groups()
      .filter((group) => group.members.length === 0)
      .map((group) => group.id),
  };
}

/** The review as a plain-text report. */
export function formatReview(review: AccessReview): string {
  const lines: string[] = [];
  for (const row of review.rows) {
    lines.push(`${row.user}${row.disabled ? ' (disabled)' : ''}`);
    for (const binding of row.bindings) {
      lines.push(`  ${binding.role} on ${binding.scope}${binding.via === 'direct' ? '' : ` via ${binding.via}`}`);
    }
  }
  if (review.expired.length > 0) {
    lines.push(`expired bindings: ${review.expired.join(', ')}`);
  }
  if (review.unusedRoles.length > 0) {
    lines.push(`unused roles: ${review.unusedRoles.join(', ')}`);
  }
  return lines.join('\n');
}
