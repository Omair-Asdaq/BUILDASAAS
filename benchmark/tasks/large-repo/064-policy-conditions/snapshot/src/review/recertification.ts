import type { Clock } from '../clock.js';
import { AuthzError } from '../errors.js';
import type { Policy } from '../store/policy.js';

export type Verdict = 'keep' | 'revoke';

export interface Campaign {
  readonly id: string;
  readonly scope: string;
  readonly deadline: number;
  /** Binding id → the verdict given, if any. */
  readonly verdicts: Map<string, { verdict: Verdict; by: string }>;
  closed: boolean;
}

/**
 * A recertification campaign: every binding on or below a scope must be confirmed by a reviewer before the
 * deadline. Closing the campaign revokes what was marked `revoke`, and what nobody confirmed.
 */
export class Recertification {
  private readonly campaigns = new Map<string, Campaign>();
  private counter = 0;

  constructor(
    private readonly policy: Policy,
    private readonly clock: Clock,
  ) {}

  start(scope: string, durationMs: number): Campaign {
    this.policy.resources.get(scope);
    this.counter += 1;
    const campaign: Campaign = { id: `cert-${this.counter}`, scope, deadline: this.clock.now() + durationMs, verdicts: new Map(), closed: false };
    this.campaigns.set(campaign.id, campaign);
    return campaign;
  }

  /** The bindings a campaign covers: those on its scope or below it, oldest first. */
  covered(id: string): string[] {
    const campaign = this.get(id);
    return this.policy
      .bindings()
      .filter((binding) => this.policy.resources.isWithin(binding.scope, campaign.scope))
      .map((binding) => binding.id);
  }

  get(id: string): Campaign {
    const campaign = this.campaigns.get(id);
    if (campaign === undefined) {
      throw new AuthzError('not_found', `no campaign ${id}`);
    }
    return campaign;
  }

  record(id: string, bindingId: string, verdict: Verdict, reviewer: string): void {
    const campaign = this.get(id);
    if (campaign.closed || this.clock.now() > campaign.deadline) {
      throw new AuthzError('invalid_request', `campaign ${id} is over`);
    }
    if (!this.covered(id).includes(bindingId)) {
      throw new AuthzError('invalid_request', `${bindingId} is not part of campaign ${id}`);
    }
    const binding = this.policy.binding(bindingId);
    if (binding.subject.kind === 'user' && binding.subject.id === reviewer) {
      throw new AuthzError('forbidden', 'nobody certifies their own access');
    }
    campaign.verdicts.set(bindingId, { verdict, by: reviewer });
  }

  /** Closes a campaign: returns the bindings revoked. */
  close(id: string): string[] {
    const campaign = this.get(id);
    if (campaign.closed) {
      throw new AuthzError('invalid_request', `campaign ${id} is already closed`);
    }
    const revoked = this.covered(id).filter((bindingId) => campaign.verdicts.get(bindingId)?.verdict !== 'keep');
    for (const bindingId of revoked) {
      this.policy.unbind(bindingId);
    }
    campaign.closed = true;
    return revoked;
  }

  progress(id: string): { covered: number; decided: number } {
    const covered = this.covered(id);
    const campaign = this.get(id);
    return { covered: covered.length, decided: covered.filter((bindingId) => campaign.verdicts.has(bindingId)).length };
  }
}
