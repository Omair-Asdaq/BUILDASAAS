import { checkAttributes } from '../attributes.js';
import type { Attributes } from '../attributes.js';
import type { Clock } from '../clock.js';
import { compileCondition, holds } from '../conditions/expression.js';
import type { Condition, ConditionEnv } from '../conditions/expression.js';
import { compareBindings, isActive } from '../model/bindings.js';
import type { Binding } from '../model/bindings.js';
import type { Deny } from '../model/denies.js';
import { checkWord } from '../model/ids.js';
import { parsePermission, permits } from '../model/permission.js';
import { subjectKey } from '../model/principals.js';
import type { Policy } from '../store/policy.js';
import { DecisionCache } from './cache.js';
import { allow, denied, refuse } from './decision.js';
import type { Decision } from './decision.js';

export type BindingOutcome = 'granted' | 'expired' | 'lacks_permission' | 'condition_false';
export type DenyOutcome = 'denied' | 'excepted' | 'not_covered' | 'condition_false';

export interface AuthorizerOptions {
  /** A cache to keep decisions in; `false` for none. One is made when not given. */
  cache?: DecisionCache | false;
}

/** Decides whether a user may do an action on a resource. */
export class Authorizer {
  readonly cache: DecisionCache | null;
  private readonly compiled = new Map<string, Condition>();

  constructor(
    readonly policy: Policy,
    private readonly clock: Clock,
    options: AuthorizerOptions = {},
  ) {
    this.cache = options.cache === false ? null : (options.cache ?? new DecisionCache());
  }

  /** Decides a check; `context` is what conditions read as `request.<name>`. */
  check(principal: string, action: string, resource: string, context?: Attributes): Decision {
    checkWord('action', action);
    const request = checkAttributes(context, 'request context');
    const key = DecisionCache.key(principal, action, resource, request);
    const cached = this.cache?.get(key, this.policy.version);
    if (cached !== undefined) {
      return cached;
    }
    const decision = this.decide(principal, action, resource, request);
    // A decision that depends on the time (an active binding may expire) is not cached: a grant that rests on
    // an expiring binding, or a refusal for want of a condition on one, changes when the binding expires.
    const expiring = decision.allowed
      ? this.policy.binding(decision.bindingId ?? '').expiresAt !== null
      : decision.reason === 'condition_not_met' && this.reaching(principal, resource).some((binding) => binding.condition !== null && binding.expiresAt !== null);
    if (!expiring) {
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

  /** What conditions read: the user's attributes and id, the resource's attributes, id and type, the context. */
  environment(principal: string, resource: string, context: Attributes): ConditionEnv {
    const user = this.policy.directory.user(principal);
    const target = this.policy.resources.get(resource);
    return { principal: { ...user.attributes, id: user.id }, resource: { ...target.attributes, id: target.id, type: target.type }, request: context };
  }

  private holds(condition: string | null, env: ConditionEnv): boolean {
    if (condition === null) {
      return true;
    }
    let compiled = this.compiled.get(condition);
    if (compiled === undefined) {
      compiled = compileCondition(condition);
      this.compiled.set(condition, compiled);
    }
    return holds(compiled, env);
  }

  bindingOutcome(binding: Binding, type: string, action: string, env: ConditionEnv, now: number): BindingOutcome {
    if (!isActive(binding, now)) {
      return 'expired';
    }
    if (!this.policy.roles.grants(binding.role, type, action)) {
      return 'lacks_permission';
    }
    return this.holds(binding.condition, env) ? 'granted' : 'condition_false';
  }

  /** What a deny makes of a check by a user whose subjects (`user:..`, `group:..`) are given. */
  denyOutcome(deny: Deny, subjects: ReadonlySet<string>, type: string, action: string, env: ConditionEnv): DenyOutcome {
    if (!subjects.has(subjectKey(deny.subject)) || !deny.permissions.some((pattern) => permits(parsePermission(pattern), type, action))) {
      return 'not_covered';
    }
    if (deny.except.some((other) => subjects.has(subjectKey(other)))) {
      return 'excepted';
    }
    return this.holds(deny.condition, env) ? 'denied' : 'condition_false';
  }

  /** The denies on a resource's scope chain, nearest scope first, then oldest. */
  deniesReaching(resource: string): Deny[] {
    return this.policy.resources.ancestors(resource).flatMap((scope) => this.policy.deniesAt(scope.id));
  }

  private decide(principal: string, action: string, resource: string, context: Attributes): Decision {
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
    const env = this.environment(principal, resource, context);
    const subjects = new Set(this.policy.directory.subjectsOf(principal).map(subjectKey));
    for (const deny of this.deniesReaching(resource)) {
      if (this.denyOutcome(deny, subjects, type, action, env) === 'denied') {
        return denied(deny.id);
      }
    }
    let blocked = false;
    for (const binding of this.reaching(principal, resource)) {
      const outcome = this.bindingOutcome(binding, type, action, env, now);
      if (outcome === 'granted') {
        return allow(binding.id);
      }
      blocked ||= outcome === 'condition_false';
    }
    return refuse(blocked ? 'condition_not_met' : 'no_matching_binding');
  }
}
