import { BudgetExceededError } from './errors.js';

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
