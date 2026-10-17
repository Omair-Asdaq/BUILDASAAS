import type { Clock } from '../clock.js';
import { compareBindings, isActive } from '../model/bindings.js';
import type { Binding } from '../model/bindings.js';
import { checkWord } from '../model/ids.js';
import { subjectKey } from '../model/principals.js';
import type { Policy } from '../store/policy.js';
import { DecisionCache } from './cache.js';
import { allow, refuse } from './decision.js';
import type { Decision } from './decision.js';

export interface AuthorizerOptions {
  /** A cache to keep decisions in; `false` for none. One is made when not given. */
  cache?: DecisionCache | false;
}

/** Decides whether a user may do an action on a resource. */
export class Authorizer {
  readonly cache: DecisionCache | null;

  constructor(
    readonly policy: Policy,
    private readonly clock: Clock,
    options: AuthorizerOptions = {},
  ) {
    this.cache = options.cache === false ? null : (options.cache ?? new DecisionCache());
  }

  check(principal: string, action: string, resource: string): Decision {
    checkWord('action', action);
    const key = DecisionCache.key(principal, action, resource);
    const cached = this.cache?.get(key, this.policy.version);
    if (cached !== undefined) {
      return cached;
    }
    const decision = this.decide(principal, action, resource);
    // A decision that depends on the time (an active binding may expire) is cached only while it holds.
    if (!decision.allowed || this.policy.binding(decision.bindingId ?? '').expiresAt === null) {
      this.cache?.set(key, this.policy.version, decision);
    }
    return decision;
  }

  /**
   * The bindings that could reach a user on a resource: for the user or one of their groups, on the resource
   * or one of its ancestors; nearest scope first, then oldest.
   */
  reaching(principal: string, resource: string): Binding[] {
    const subjects = new Set(this.policy.directory.subjectsOf(principal).map(subjectKey));
    const out: Binding[] = [];
    for (const scope of this.policy.resources.ancestors(resource)) {
      out.push(...this.policy.bindingsAt(scope.id).filter((binding) => subjects.has(subjectKey(binding.subject))).sort(compareBindings));
    }
    return out;
  }

  private decide(principal: string, action: string, resource: string): Decision {
    if (!this.policy.directory.hasUser(principal)) {
      return refuse('unknown_principal');
    }
    if (this.policy.directory.user(principal).disabled) {
      return refuse('disabled_principal');
    }
    if (!this.policy.resources.has(resource)) {
      return refuse('unknown_resource');
    }
    const type = this.policy.resources.get(resource).type;
    const now = this.clock.now();
    for (const binding of this.reaching(principal, resource)) {
      if (isActive(binding, now) && this.policy.roles.grants(binding.role, type, action)) {
        return allow(binding.id);
      }
    }
    return refuse('no_matching_binding');
  }
}
