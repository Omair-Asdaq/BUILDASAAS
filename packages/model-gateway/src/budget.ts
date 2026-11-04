import { BudgetExceededError } from './errors.js';
import type { RouteKey } from './types.js';

function assertTokens(value: number, message: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new BudgetExceededError(`${message}: ${String(value)}`);
  }
}

/** Two-phase budget control: reserve before a call, reconcile after. */
export interface BudgetCheck {
  reserve(estimatedTokens: number): void;
  /**
   * Settle one attempt: release its reservation and charge what it actually used. An attempt that
   * failed *after* reaching the provider is settled here too, so a retry is never free (§Phase L1).
   */
  reconcile(estimatedTokens: number, actualTokens: number): void;
  /** Return a reservation for an attempt that will not spend — it never reached the provider. */
  release(estimatedTokens: number): void;
}

/**
 * Token circuit breaker. Refuses `reserve` once reserved + spent tokens would cross the
 * ceiling, so a runaway loop stops before spending more (see
 * `docs/ARCHITECTURE-IMPROVEMENTS.md` §4.1).
 *
 * A reservation is held until the attempt it belongs to settles: `reconcile` releases it and records
 * reported usage, `release` returns it untouched. A provider attempt with unknown usage may retain its
 * reservation for the life of the process; it must not be mistaken for reported usage.
 */
export class TokenBudget implements BudgetCheck {
  private reserved = 0;
  private spent = 0;

  constructor(private readonly limitTokens: number) {
    assertTokens(limitTokens, 'invalid token limit');
  }

  reserve(estimatedTokens: number): void {
    assertTokens(estimatedTokens, 'invalid token estimate');
    const projected = this.spent + this.reserved + estimatedTokens;
    if (projected > this.limitTokens) {
      throw new BudgetExceededError(`token budget exceeded: ${projected} > ${this.limitTokens}`);
    }
    this.reserved += estimatedTokens;
  }

  release(estimatedTokens: number): void {
    assertTokens(estimatedTokens, 'invalid token estimate');
    this.reserved = Math.max(0, this.reserved - estimatedTokens);
  }

  reconcile(estimatedTokens: number, actualTokens: number): void {
    assertTokens(estimatedTokens, 'invalid token estimate');
    assertTokens(actualTokens, 'invalid token usage');
    this.release(estimatedTokens);
    this.spent += actualTokens;
  }

  get spentTokens(): number {
    return this.spent;
  }

  get reservedTokens(): number {
    return this.reserved;
  }
}

/** Two-phase cost control, in USD, tracked **per route** (`provider|model`). */
export interface ProviderCostBudget {
  /** Refuse a call whose estimated reservation would cross that route's configured cap. */
  reserve(route: RouteKey, estimatedUsd: number): void;
  /** Drop a reservation for a call that did not reach the provider. */
  release(route: RouteKey, estimatedUsd: number): void;
  /** Record an estimated cost based on reported usage and configured prices. */
  reconcile(route: RouteKey, actualUsd: number): void;
  /**
   * Re-establish a hold a previous process took and did not settle (`ProviderCostCaps` only). No cap
   * check: the attempt already happened, so refusing the hold would restore headroom that may have
   * been spent. A hold larger than the cap leaves zero headroom, not free headroom.
   */
  recover?(route: RouteKey, estimatedUsd: number): void;
  /** What the route may still spend, in USD, after what it spent and holds; `null` when it has no cap. */
  remainingUsd?(route: RouteKey): number | null;
}

/**
 * A USD ceiling per **route** (Phase 3b, keyed per route in Phase L1). A token budget bounds
 * *volume*; this bounds *money*, and it is per route because two models behind one provider are two
 * bills — a single per-provider ceiling would let one model consume the other's headroom, and one
 * provider's spend could mask a runaway on another model.
 *
 * A route with no configured cap is unbounded (the map is the whole policy). Like `TokenBudget`,
 * the reservation is an estimate taken before the call. Token estimation, provider behavior and
 * configured prices may differ from the eventual bill; this in-memory cap is not a billing guarantee.
 */
export class ProviderCostCaps implements ProviderCostBudget {
  private readonly spent = new Map<RouteKey, number>();
  private readonly reserved = new Map<RouteKey, number>();
  private readonly capsUsd: Partial<Record<RouteKey, number>>;

  constructor(capsUsd: Partial<Record<RouteKey, number>>) {
    this.capsUsd = { ...capsUsd };
    for (const [route, cap] of Object.entries(this.capsUsd)) {
      if (cap !== undefined && (!Number.isFinite(cap) || cap < 0)) {
        throw new BudgetExceededError(`invalid cost cap for '${route}': ${String(cap)}`);
      }
    }
  }

  reserve(route: RouteKey, estimatedUsd: number): void {
    if (!Number.isFinite(estimatedUsd) || estimatedUsd < 0) {
      throw new BudgetExceededError(`invalid cost estimate: ${String(estimatedUsd)}`);
    }
    const cap = this.capsUsd[route];
    if (cap === undefined) {
      return;
    }
    const projected = (this.spent.get(route) ?? 0) + (this.reserved.get(route) ?? 0) + estimatedUsd;
    if (projected > cap) {
      throw new BudgetExceededError(
        `cost cap exceeded for '${route}': ${projected.toFixed(6)} > ${cap.toFixed(6)} USD`,
      );
    }
    this.reserved.set(route, (this.reserved.get(route) ?? 0) + estimatedUsd);
  }

  release(route: RouteKey, estimatedUsd: number): void {
    if (!Number.isFinite(estimatedUsd) || estimatedUsd < 0) {
      throw new BudgetExceededError(`invalid cost estimate: ${String(estimatedUsd)}`);
    }
    const held = this.reserved.get(route) ?? 0;
    this.reserved.set(route, Math.max(0, held - estimatedUsd));
  }

  reconcile(route: RouteKey, actualUsd: number): void {
    if (!Number.isFinite(actualUsd) || actualUsd < 0) {
      throw new BudgetExceededError(`invalid cost: ${String(actualUsd)}`);
    }
    this.spent.set(route, (this.spent.get(route) ?? 0) + actualUsd);
  }

  /**
   * Re-applies a hold that a previous process opened and did not settle, without the cap check: the
   * attempt already happened, so a hold that would cross the cap must still be taken — the alternative
   * is a restart that hands back headroom it may already have spent. A route with no configured cap is
   * unbounded, so there is nothing to hold and this is a no-op for it, exactly as `reserve` is.
   */
  recover(route: RouteKey, estimatedUsd: number): void {
    if (!Number.isFinite(estimatedUsd) || estimatedUsd < 0) {
      throw new BudgetExceededError(`invalid cost hold: ${String(estimatedUsd)}`);
    }
    if (this.capsUsd[route] === undefined) {
      return;
    }
    this.reserved.set(route, (this.reserved.get(route) ?? 0) + estimatedUsd);
  }

  spentUsd(route: RouteKey): number {
    return this.spent.get(route) ?? 0;
  }

  remainingUsd(route: RouteKey): number | null {
    const cap = this.capsUsd[route];
    if (cap === undefined) {
      return null;
    }
    return Math.max(0, cap - (this.spent.get(route) ?? 0) - (this.reserved.get(route) ?? 0));
  }
}
