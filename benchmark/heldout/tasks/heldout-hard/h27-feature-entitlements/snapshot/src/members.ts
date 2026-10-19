import { AppError } from './errors.js';
import type { PlanCatalog } from './plans.js';
import type { WorkspaceDirectory } from './workspaces.js';

export type MemberRole = 'owner' | 'member';

export interface Member {
  workspaceId: string;
  email: string;
  role: MemberRole;
  joinedAt: string;
}

export type InviteStatus = 'pending' | 'accepted' | 'cancelled';

export interface Invite {
  id: string;
  workspaceId: string;
  email: string;
  status: InviteStatus;
  createdAt: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** An email address, trimmed and in lower case, or `invalid_input`. */
export function checkEmail(email: string): string {
  const address = email.trim().toLowerCase();
  if (!EMAIL.test(address)) {
    throw new AppError('invalid_input', `not an email address: ${email}`);
  }
  return address;
}

/** A workspace's members and invitations. Members and pending invitations take seats. */
export class MemberService {
  private readonly members: Member[] = [];
  private readonly invites = new Map<string, Invite>();
  private sequence = 0;

  constructor(
    private readonly workspaces: WorkspaceDirectory,
    private readonly catalog: PlanCatalog,
    private readonly clock: () => Date,
  ) {}

  /** The workspace's first member. A workspace always has its owner, whatever its seats. */
  addOwner(workspaceId: string, email: string): Member {
    this.workspaces.get(workspaceId);
    const address = checkEmail(email);
    if (this.members.some((member) => member.workspaceId === workspaceId && member.role === 'owner')) {
      throw new AppError('duplicate', `${workspaceId} already has an owner`);
    }
    return this.join(workspaceId, address, 'owner');
  }

  invite(workspaceId: string, email: string): Invite {
    const workspace = this.workspaces.get(workspaceId);
    const address = checkEmail(email);
    if (this.isMember(workspaceId, address) || this.pending(workspaceId).some((invite) => invite.email === address)) {
      throw new AppError('duplicate', `${address} is already a member of ${workspaceId}, or invited`);
    }
    const { limits } = this.catalog.get(workspace.planId);
    const used = this.seatsUsed(workspaceId);
    if (used >= limits.seats) {
      throw new AppError('limit_reached', `${workspaceId} has ${String(used)} of ${String(limits.seats)} seats`);
    }
    this.sequence += 1;
    const invite: Invite = {
      id: `inv${String(this.sequence)}`,
      workspaceId,
      email: address,
      status: 'pending',
      createdAt: this.clock().toISOString(),
    };
    this.invites.set(invite.id, invite);
    return { ...invite };
  }

  /** Accepts a pending invitation, which already holds its seat. */
  accept(inviteId: string): Member {
    const invite = this.requirePending(inviteId);
    invite.status = 'accepted';
    return this.join(invite.workspaceId, invite.email, 'member');
  }

  cancel(inviteId: string): Invite {
    const invite = this.requirePending(inviteId);
    invite.status = 'cancelled';
    return { ...invite };
  }

  /** Removes a member; the owner stays. */
  remove(workspaceId: string, email: string): void {
    const address = checkEmail(email);
    const index = this.members.findIndex((member) => member.workspaceId === workspaceId && member.email === address);
    if (index === -1) {
      throw new AppError('not_found', `${address} is not a member of ${workspaceId}`);
    }
    if (this.members[index]?.role === 'owner') {
      throw new AppError('forbidden', `the owner of ${workspaceId} cannot be removed`);
    }
    this.members.splice(index, 1);
  }

  /** The seats a workspace has taken: its members and its pending invitations. */
  seatsUsed(workspaceId: string): number {
    return this.list(workspaceId).length + this.pending(workspaceId).length;
  }

  /** A workspace's members, in the order they joined. */
  list(workspaceId: string): Member[] {
    return this.members.filter((member) => member.workspaceId === workspaceId).map((member) => ({ ...member }));
  }

  /** A workspace's pending invitations, oldest first. */
  pending(workspaceId: string): Invite[] {
    return [...this.invites.values()]
      .filter((invite) => invite.workspaceId === workspaceId && invite.status === 'pending')
      .map((invite) => ({ ...invite }));
  }

  private isMember(workspaceId: string, address: string): boolean {
    return this.members.some((member) => member.workspaceId === workspaceId && member.email === address);
  }

  private join(workspaceId: string, email: string, role: MemberRole): Member {
    const member: Member = { workspaceId, email, role, joinedAt: this.clock().toISOString() };
    this.members.push(member);
    return { ...member };
  }

  private requirePending(inviteId: string): Invite {
    const invite = this.invites.get(inviteId);
    if (invite === undefined) {
      throw new AppError('not_found', `no invitation ${inviteId}`);
    }
    if (invite.status !== 'pending') {
      throw new AppError('invalid_input', `invitation ${inviteId} is ${invite.status}`);
    }
    return invite;
  }
}
