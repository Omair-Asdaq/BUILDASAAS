import { checkAttributes } from '../attributes.js';
import type { Attributes } from '../attributes.js';
import { subjectKey } from '../model/principals.js';
import type { Subject } from '../model/principals.js';
import type { Authorizer, BindingOutcome, DenyOutcome } from './authorizer.js';
import type { Decision } from './decision.js';

export type Outcome = BindingOutcome;

export interface DenyConsideration {
  readonly denyId: string;
  readonly scope: string;
  readonly outcome: DenyOutcome;
}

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
  /** Every deny on the resource's scope chain, nearest scope first, and what it made of the check. */
  readonly denies: readonly DenyConsideration[];
}

/** Why a check came out as it did. */
export function explain(authorizer: Authorizer, principal: string, action: string, resource: string, now: number, context?: Attributes): Explanation {
  const decision = authorizer.check(principal, action, resource, context);
  const policy = authorizer.policy;
  if (!policy.directory.hasUser(principal) || !policy.resources.has(resource)) {
    return { decision, considered: [], denies: [] };
  }
  const type = policy.resources.get(resource).type;
  const env = authorizer.environment(principal, resource, checkAttributes(context, 'request context'));
  const considered = authorizer.reaching(principal, resource).map(
    (binding): Consideration => ({
      bindingId: binding.id,
      role: binding.role,
      scope: binding.scope,
      subject: binding.subject,
      outcome: authorizer.bindingOutcome(binding, type, action, env, now),
    }),
  );
  const subjects = new Set(policy.directory.subjectsOf(principal).map(subjectKey));
  const denies = authorizer.deniesReaching(resource).map(
    (deny): DenyConsideration => ({ denyId: deny.id, scope: deny.scope, outcome: authorizer.denyOutcome(deny, subjects, type, action, env) }),
  );
  return { decision, considered, denies };
}
