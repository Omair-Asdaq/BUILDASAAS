import type { Subject } from './principals.js';

/**
 * Takes access away: checks by the subject (a user, or members of a group) on the scope or below, for
 * actions matching one of the patterns, are refused when the condition holds, unless the principal is (or is
 * in) one of the exceptions.
 */
export interface Deny {
  readonly id: string;
  readonly subject: Subject;
  readonly scope: string;
  readonly permissions: readonly string[];
  readonly condition: string | null;
  readonly except: readonly Subject[];
  readonly createdAt: number;
}

export interface DenyInput {
  subject: Subject;
  scope: string;
  permissions: readonly string[];
  condition?: string | null;
  except?: readonly Subject[];
}
