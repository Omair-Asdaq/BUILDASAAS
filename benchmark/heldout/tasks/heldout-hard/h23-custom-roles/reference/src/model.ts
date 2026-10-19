import type { Permission } from './permissions.js';

export interface Org {
  readonly id: string;
  name: string;
}

export interface Member {
  readonly orgId: string;
  readonly userId: string;
  /** The name of the member's role in the organisation: built-in or custom. */
  role: string;
}

export interface Project {
  readonly id: string;
  readonly orgId: string;
  name: string;
}

/** A role a member holds on one project, on top of their role in the organisation. */
export interface ProjectGrant {
  readonly projectId: string;
  readonly userId: string;
  role: string;
}

/** A role an organisation defined: what it inherits from, and what it adds. */
export interface CustomRole {
  readonly orgId: string;
  readonly name: string;
  inherits: string;
  adds: Permission[];
}
