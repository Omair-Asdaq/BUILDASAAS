import type { Authorizer } from '../engine/authorizer.js';

export interface AccessDifference {
  readonly resource: string;
  readonly action: string;
  /** Which of the two users may: `a`, `b`. */
  readonly only: 'a' | 'b';
}

/**
 * Where two users' access differs, for the actions given: a new starter "should have what Bob has". Resources
 * parents first, actions in the order given.
 */
export function compareAccess(authorizer: Authorizer, a: string, b: string, actions: readonly string[]): AccessDifference[] {
  const out: AccessDifference[] = [];
  for (const resource of authorizer.policy.resources.list()) {
    for (const action of actions) {
      const left = authorizer.check(a, action, resource.id).allowed;
      const right = authorizer.check(b, action, resource.id).allowed;
      if (left !== right) {
        out.push({ resource: resource.id, action, only: left ? 'a' : 'b' });
      }
    }
  }
  return out;
}

/** Who may do each action on a resource: `{ read: [...], write: [...] }`. */
export function accessSummary(authorizer: Authorizer, resource: string, actions: readonly string[]): Record<string, string[]> {
  const users = authorizer.policy.directory.users();
  return Object.fromEntries(actions.map((action) => [action, users.filter((user) => authorizer.check(user.id, action, resource).allowed).map((user) => user.id)]));
}

/** The users with no access at all to anything, for the action given: accounts that may not be needed. */
export function usersWithoutAccess(authorizer: Authorizer, action = 'read'): string[] {
  const resources = authorizer.policy.resources.list();
  return authorizer.policy.directory
    .users()
    .filter((user) => !user.disabled && !resources.some((resource) => authorizer.check(user.id, action, resource.id).allowed))
    .map((user) => user.id);
}
