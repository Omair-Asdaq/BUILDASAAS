import type { Member, Org, Project, ProjectGrant } from './model.js';

const key = (a: string, b: string): string => `${a}/${b}`;

/** The directory's records, in memory. The services own every rule; this only keeps and finds. */
export class Directory {
  readonly orgs = new Map<string, Org>();
  readonly projects = new Map<string, Project>();
  private readonly members = new Map<string, Member>();
  private readonly grants = new Map<string, ProjectGrant>();
  private sequence = 0;

  nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${String(this.sequence)}`;
  }

  member(orgId: string, userId: string): Member | undefined {
    return this.members.get(key(orgId, userId));
  }

  putMember(member: Member): void {
    this.members.set(key(member.orgId, member.userId), member);
  }

  removeMember(orgId: string, userId: string): void {
    this.members.delete(key(orgId, userId));
  }

  /** An organisation's members, by user id. */
  membersOf(orgId: string): Member[] {
    return [...this.members.values()]
      .filter((member) => member.orgId === orgId)
      .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  }

  grant(projectId: string, userId: string): ProjectGrant | undefined {
    return this.grants.get(key(projectId, userId));
  }

  putGrant(grant: ProjectGrant): void {
    this.grants.set(key(grant.projectId, grant.userId), grant);
  }

  removeGrant(projectId: string, userId: string): void {
    this.grants.delete(key(projectId, userId));
  }

  /** Every grant on the organisation's projects. */
  grantsInOrg(orgId: string): ProjectGrant[] {
    return [...this.grants.values()].filter(
      (grant) => this.projects.get(grant.projectId)?.orgId === orgId,
    );
  }
}
