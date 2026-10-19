export interface Org {
  readonly id: string;
  name: string;
}

export interface Member {
  readonly orgId: string;
  readonly userId: string;
  /** The name of the member's role in the organisation. */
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
