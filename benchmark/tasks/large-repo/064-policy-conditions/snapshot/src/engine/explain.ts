import { isActive } from '../model/bindings.js';
import type { Subject } from '../model/principals.js';
import type { Authorizer } from './authorizer.js';
import type { Decision } from './decision.js';

export type Outcome = 'granted' | 'expired' | 'lacks_permission';

export interface Consideration {
  readonly bindingId: string;
  readonly role: string;
  readonly scope: string;
  readonly subject: Subject;
  readonly outcome: Outcome;
}

export interface Explanation {
  readonly decision: Decision;
  /** Every binding that reaches the user on the resource, nearest scope first, and what came of it. */
  readonly considered: readonly Consideration[];
}

/** Why a check came out as it did. */
export function explain(authorizer: Authorizer, principal: string, action: string, resource: string, now: number): Explanation {
  const decision = authorizer.check(principal, action, resource);
  const policy = authorizer.policy;
  if (!policy.directory.hasUser(principal) || !policy.resources.has(resource)) {
    return { decision, considered: [] };
  }
  const type = policy.resources.get(resource).type;
  const considered = authorizer.reaching(principal, resource).map((binding): Consideration => {
    const outcome: Outcome = !isActive(binding, now) ? 'expired' : policy.roles.grants(binding.role, type, action) ? 'granted' : 'lacks_permission';
    return { bindingId: binding.id, role: binding.role, scope: binding.scope, subject: binding.subject, outcome };
  });
  return { decision, considered };
}
