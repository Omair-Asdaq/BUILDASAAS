import type { Clock } from '../clock.js';
import { AuthzError } from '../errors.js';
import { isActive } from '../model/bindings.js';
import type { Policy } from '../store/policy.js';

export interface Delegation {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly scope: string;
  /** The bindings made for the delegate, one per role delegated. */
  readonly bindings: readonly string[];
  readonly until: number;
  revoked: boolean;
}

/**
 * Cover while someone is away: a user hands the roles they hold directly on a scope to someone else, until a
 * time. The delegate gets bindings of their own that expire then; revoking removes them early. Roles held
 * through groups are not delegated: the delegate should be added to the group instead.
 */
export class Delegations {
  private readonly items = new Map<string, Delegation>();
  private counter = 0;

  constructor(
    private readonly policy: Policy,
    private readonly clock: Clock,
  ) {}

  delegate(from: string, to: string, scope: string, until: number): Delegation {
    const policy = this.policy;
    if (from === to) {
      throw new AuthzError('invalid_request', 'a user cannot delegate to themselves');
    }
    if (policy.directory.user(to).disabled) {
      throw new AuthzError('invalid_request', `${to} is disabled`);
    }
    policy.resources.get(scope);
    const now = this.clock.now();
    if (until <= now) {
      throw new AuthzError('invalid_request', 'a delegation must end in the future');
    }
    const roles = [
      ...new Set(
        policy
          .bindingsOf({ kind: 'user', id: from })
          .filter((binding) => binding.scope === scope && isActive(binding, now))
          .map((binding) => binding.role),
      ),
    ];
    if (roles.length === 0) {
      throw new AuthzError('invalid_request', `${from} holds no role directly on ${scope}`);
    }
    const bindings = roles.map((role) => policy.bind({ role, subject: { kind: 'user', id: to }, scope, expiresAt: until }).id);
    this.counter += 1;
    const delegation: Delegation = { id: `del-${this.counter}`, from, to, scope, bindings, until, revoked: false };
    this.items.set(delegation.id, delegation);
    return delegation;
  }

  revoke(id: string): void {
    const delegation = this.items.get(id);
    if (delegation === undefined) {
      throw new AuthzError('not_found', `no delegation ${id}`);
    }
    if (delegation.revoked) {
      return;
    }
    for (const binding of delegation.bindings) {
      if (this.policy.bindings().some((existing) => existing.id === binding)) {
        this.policy.unbind(binding);
      }
    }
    delegation.revoked = true;
  }

  /** Delegations still in force, given or received by `user`. */
  active(user: string): Delegation[] {
    const now = this.clock.now();
    return [...this.items.values()].filter((delegation) => !delegation.revoked && now < delegation.until && (delegation.from === user || delegation.to === user));
  }
}
