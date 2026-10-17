import type { Attributes } from './attributes.js';
import { AuditLog } from './audit/log.js';
import { SystemClock } from './clock.js';
import type { Clock } from './clock.js';
import { AuthzError } from './errors.js';
import { Authorizer } from './engine/authorizer.js';
import { describeDecision } from './engine/decision.js';
import type { Decision } from './engine/decision.js';
import { explain } from './engine/explain.js';
import type { Explanation } from './engine/explain.js';
import { exportPolicy, importPolicy } from './io/document.js';
import type { PolicyDocument } from './io/document.js';
import { lintPolicy } from './lint/lint.js';
import type { LintWarning } from './lint/lint.js';
import { accessibleResources, whoCan } from './query/access.js';
import { accessReview } from './review/access-review.js';
import type { AccessReview } from './review/access-review.js';
import { Policy } from './store/policy.js';

export interface ServiceOptions {
  clock?: Clock;
  /** Cache decisions (the default). */
  cache?: boolean;
  auditLimit?: number;
}

/** The authorizer, its policy and its audit log, as one object. Every decision through it is audited. */
export class AuthzService {
  readonly clock: Clock;
  readonly policy: Policy;
  readonly authorizer: Authorizer;
  readonly audit: AuditLog;

  constructor(options: ServiceOptions = {}, policy?: Policy) {
    this.clock = options.clock ?? new SystemClock();
    this.policy = policy ?? new Policy(this.clock);
    this.authorizer = new Authorizer(this.policy, this.clock, options.cache === false ? { cache: false } : {});
    this.audit = new AuditLog(options.auditLimit);
    this.policy.onChange((change) => this.audit.change(this.clock.now(), change));
  }

  static fromDocument(document: PolicyDocument, options: ServiceOptions = {}): AuthzService {
    const clock = options.clock ?? new SystemClock();
    return new AuthzService({ ...options, clock }, importPolicy(document, clock));
  }

  check(principal: string, action: string, resource: string, context?: Attributes): Decision {
    const decision = this.authorizer.check(principal, action, resource, context);
    this.audit.decision(this.clock.now(), principal, action, resource, decision);
    return decision;
  }

  /** Like `check`, but a refusal throws `forbidden`. */
  require(principal: string, action: string, resource: string): void {
    const decision = this.check(principal, action, resource);
    if (!decision.allowed) {
      throw new AuthzError('forbidden', `${principal} may not ${action} ${resource}: ${describeDecision(decision)}`);
    }
  }

  /** Several checks for one user, in order. */
  checkAll(principal: string, checks: readonly { action: string; resource: string }[]): Decision[] {
    return checks.map((check) => this.check(principal, check.action, check.resource));
  }

  explain(principal: string, action: string, resource: string, context?: Attributes): Explanation {
    return explain(this.authorizer, principal, action, resource, this.clock.now(), context);
  }

  accessible(principal: string, action: string, type?: string): string[] {
    return accessibleResources(this.authorizer, principal, action, type);
  }

  whoCan(action: string, resource: string): string[] {
    return whoCan(this.authorizer, action, resource);
  }

  review(): AccessReview {
    return accessReview(this.policy, this.clock);
  }

  lint(): LintWarning[] {
    return lintPolicy(this.policy, this.clock);
  }

  export(): PolicyDocument {
    return exportPolicy(this.policy);
  }
}
