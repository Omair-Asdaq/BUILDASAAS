import type { Clock } from '../clock.js';
import { AuthzError } from '../errors.js';
import type { Policy } from '../store/policy.js';

/** A share link: whoever holds it may do what a role allows on one resource (and below), until it expires. */
export interface ShareLink {
  readonly token: string;
  readonly role: string;
  readonly resource: string;
  readonly createdBy: string;
  readonly expiresAt: number;
  uses: number;
  readonly maxUses: number | null;
  disabled: boolean;
}

export type LinkDecision = { readonly allowed: true } | { readonly allowed: false; readonly reason: 'unknown_link' | 'link_expired' | 'link_used_up' | 'outside_link' | 'role_lacks_permission' };

/** Share links for people outside the directory. Each use of a link that allows a check counts. */
export class ShareLinks {
  private readonly links = new Map<string, ShareLink>();

  constructor(
    private readonly policy: Policy,
    private readonly clock: Clock,
    private readonly newToken: () => string = () => Math.random().toString(36).slice(2, 12),
  ) {}

  create(input: { role: string; resource: string; createdBy: string; ttlMs: number; maxUses?: number }): ShareLink {
    this.policy.roles.get(input.role);
    this.policy.resources.get(input.resource);
    this.policy.directory.user(input.createdBy);
    if (input.ttlMs <= 0) {
      throw new AuthzError('invalid_request', 'a link must last some time');
    }
    const link: ShareLink = {
      token: this.newToken(),
      role: input.role,
      resource: input.resource,
      createdBy: input.createdBy,
      expiresAt: this.clock.now() + input.ttlMs,
      uses: 0,
      maxUses: input.maxUses ?? null,
      disabled: false,
    };
    this.links.set(link.token, link);
    return link;
  }

  check(token: string, action: string, resource: string): LinkDecision {
    const link = this.links.get(token);
    if (link === undefined || link.disabled) {
      return { allowed: false, reason: 'unknown_link' };
    }
    if (this.clock.now() >= link.expiresAt) {
      return { allowed: false, reason: 'link_expired' };
    }
    if (link.maxUses !== null && link.uses >= link.maxUses) {
      return { allowed: false, reason: 'link_used_up' };
    }
    if (!this.policy.resources.has(resource) || !this.policy.resources.isWithin(resource, link.resource)) {
      return { allowed: false, reason: 'outside_link' };
    }
    if (!this.policy.roles.grants(link.role, this.policy.resources.get(resource).type, action)) {
      return { allowed: false, reason: 'role_lacks_permission' };
    }
    link.uses += 1;
    return { allowed: true };
  }

  disable(token: string): void {
    const link = this.links.get(token);
    if (link === undefined) {
      throw new AuthzError('not_found', 'no such link');
    }
    link.disabled = true;
  }

  linksTo(resource: string): ShareLink[] {
    return [...this.links.values()].filter((link) => !link.disabled && this.policy.resources.isWithin(resource, link.resource));
  }
}
