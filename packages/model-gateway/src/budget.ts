import { BudgetExceededError } from './errors.js';
import type { ProviderId } from './types.js';

/** Two-phase budget control: reserve before a call, reconcile after. */
export interface BudgetCheck {
  reserve(estimatedTokens: number): void;
  reconcile(actualTokens: number): void;
}

/**
 * Token circuit breaker. Refuses `reserve` once reserved + spent tokens would cross the
 * ceiling, so a runaway loop stops before spending more (see
 * `docs/ARCHITECTURE-IMPROVEMENTS.md` §4.1).
 */
export class TokenBudget implements BudgetCheck {
  private reserved = 0;
  private spent = 0;

  constructor(private readonly limitTokens: number) {}

  reserve(estimatedTokens: number): void {
    if (!Number.isFinite(estimatedTokens) || estimatedTokens < 0) {
      throw new BudgetExceededError(`invalid token estimate: ${String(estimatedTokens)}`);
    }
    const projected = this.spent + this.reserved + estimatedTokens;
    if (projected > this.limitTokens) {
      throw new BudgetExceededError(`token budget exceeded: ${projected} > ${this.limitTokens}`);
    }
    this.reserved += estimatedTokens;
  }

  reconcile(actualTokens: number): void {
    if (!Number.isFinite(actualTokens) || actualTokens < 0) {
      throw new BudgetExceededError(`invalid token usage: ${String(actualTokens)}`);
    }
    this.spent += actualTokens;
  }

  get spentTokens(): number {
    return this.spent;
  }
}

/** Two-phase cost control, in USD, tracked **per provider**. */
export interface ProviderCostBudget {
  /** Refuse a call whose upper-bound cost would cross that provider's cap. */
  reserve(provider: ProviderId, estimatedUsd: number): void;
  /** Drop a reservation for a call that did not reach the provider. */
  release(provider: ProviderId, estimatedUsd: number): void;
  /** Record what the provider actually charged. */
  reconcile(provider: ProviderId, actualUsd: number): void;
}

/**
 * A USD ceiling per provider (Phase 3b). A token budget bounds *volume*; this bounds *money*, and it
 * is per provider because a second family means a second bill — the two are not interchangeable, and a
 * single global ceiling would let one provider consume the other's headroom.
 *
 * A provider with no configured cap is unbounded (the map is the whole policy). Like `TokenBudget`,
 * the reservation is an upper bound taken before the call, so a cap can only be crossed by rounding,
 * never by an unbounded call.
 */
export class ProviderCostCaps implements ProviderCostBudget {
  private readonly spent = new Map<ProviderId, number>();
  private readonly reserved = new Map<ProviderId, number>();

  constructor(private readonly capsUsd: Partial<Record<ProviderId, number>>) {
    for (const [provider, cap] of Object.entries(capsUsd)) {
      if (cap !== undefined && (!Number.isFinite(cap) || cap < 0)) {
        throw new BudgetExceededError(`invalid cost cap for '${provider}': ${String(cap)}`);
      }
    }
  }

  reserve(provider: ProviderId, estimatedUsd: number): void {
    if (!Number.isFinite(estimatedUsd) || estimatedUsd < 0) {
      throw new BudgetExceededError(`invalid cost estimate: ${String(estimatedUsd)}`);
    }
    const cap = this.capsUsd[provider];
    if (cap === undefined) {
      return;
    }
    const projected = (this.spent.get(provider) ?? 0) + (this.reserved.get(provider) ?? 0) + estimatedUsd;
    if (projected > cap) {
      throw new BudgetExceededError(
        `cost cap exceeded for '${provider}': ${projected.toFixed(6)} > ${cap.toFixed(6)} USD`,
      );
    }
    this.reserved.set(provider, (this.reserved.get(provider) ?? 0) + estimatedUsd);
  }

  release(provider: ProviderId, estimatedUsd: number): void {
    const held = this.reserved.get(provider) ?? 0;
    this.reserved.set(provider, Math.max(0, held - estimatedUsd));
  }

  reconcile(provider: ProviderId, actualUsd: number): void {
    if (!Number.isFinite(actualUsd) || actualUsd < 0) {
      throw new BudgetExceededError(`invalid cost: ${String(actualUsd)}`);
    }
    this.spent.set(provider, (this.spent.get(provider) ?? 0) + actualUsd);
  }

  spentUsd(provider: ProviderId): number {
    return this.spent.get(provider) ?? 0;
  }
}
