import type { Clock } from '../clock.js';
import { isActive } from '../model/bindings.js';
import type { Policy } from '../store/policy.js';

/** Two roles nobody should hold together on overlapping scopes: who raises a payment should not approve it. */
export interface DutyRule {
  readonly name: string;
  readonly roles: readonly [string, string];
}

export interface DutyConflict {
  readonly rule: string;
  readonly user: string;
  readonly bindings: readonly [string, string];
}

/**
 * Users who hold both roles of a rule through active bindings (directly or through groups) on scopes where
 * one lies within the other.
 */
export function dutyConflicts(policy: Policy, clock: Clock, rules: readonly DutyRule[]): DutyConflict[] {
  const now = clock.now();
  const out: DutyConflict[] = [];
  for (const user of policy.directory.users()) {
    const subjects = new Set(policy.directory.subjectsOf(user.id).map((subject) => `${subject.kind}:${subject.id}`));
    const held = policy.bindings().filter((binding) => isActive(binding, now) && subjects.has(`${binding.subject.kind}:${binding.subject.id}`));
    for (const rule of rules) {
      const first = held.filter((binding) => binding.role === rule.roles[0]);
      const second = held.filter((binding) => binding.role === rule.roles[1]);
      for (const a of first) {
        const b = second.find((other) => policy.resources.isWithin(a.scope, other.scope) || policy.resources.isWithin(other.scope, a.scope));
        if (b !== undefined) {
          out.push({ rule: rule.name, user: user.id, bindings: [a.id, b.id] });
          break;
        }
      }
    }
  }
  return out;
}
