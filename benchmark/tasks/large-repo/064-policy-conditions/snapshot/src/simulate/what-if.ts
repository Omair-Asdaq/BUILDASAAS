import { ManualClock } from '../clock.js';
import type { Decision } from '../engine/decision.js';
import { exportPolicy } from '../io/document.js';
import { AuthzService } from '../service.js';
import type { Policy } from '../store/policy.js';

export interface Probe {
  readonly principal: string;
  readonly action: string;
  readonly resource: string;
}

export interface ChangedDecision extends Probe {
  readonly before: Decision;
  readonly after: Decision;
}

/**
 * What a change would do before it is made: the policy is copied (through its document), the change applied
 * to the copy, and the probes checked on both. Only probes whose outcome changes are returned.
 */
export function whatIf(policy: Policy, change: (copy: Policy) => void, probes: readonly Probe[]): ChangedDecision[] {
  const clock = new ManualClock(policy.clock.now());
  const before = AuthzService.fromDocument(exportPolicy(policy), { clock, cache: false });
  const after = AuthzService.fromDocument(exportPolicy(policy), { clock, cache: false });
  change(after.policy);
  const out: ChangedDecision[] = [];
  for (const probe of probes) {
    const was = before.authorizer.check(probe.principal, probe.action, probe.resource);
    const now = after.authorizer.check(probe.principal, probe.action, probe.resource);
    if (was.allowed !== now.allowed) {
      out.push({ ...probe, before: was, after: now });
    }
  }
  return out;
}

/** Every user × every resource for one action: the probes that cover a policy entirely. */
export function everyProbe(policy: Policy, action: string): Probe[] {
  return policy.directory.users().flatMap((user) => policy.resources.list().map((resource) => ({ principal: user.id, action, resource: resource.id })));
}
