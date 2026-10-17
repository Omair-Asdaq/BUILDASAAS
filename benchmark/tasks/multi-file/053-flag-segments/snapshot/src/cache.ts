import { contextKey, type EvaluationContext } from './context.js';
import type { Evaluation } from './evaluate.js';
import type { Environment, Flag } from './flags.js';

/** Remembered evaluations; one is served only while the flag is at the version it was made from. */
export class EvaluationCache {
  private readonly entries = new Map<string, { version: number; evaluation: Evaluation }>();
  private hits = 0;
  private misses = 0;

  get(flag: Flag, environment: Environment, context: EvaluationContext): Evaluation | undefined {
    const entry = this.entries.get(this.keyOf(flag, environment, context));
    if (entry !== undefined && entry.version === flag.version) {
      this.hits += 1;
      return entry.evaluation;
    }
    this.misses += 1;
    return undefined;
  }

  set(flag: Flag, environment: Environment, context: EvaluationContext, evaluation: Evaluation): void {
    this.entries.set(this.keyOf(flag, environment, context), { version: flag.version, evaluation });
  }

  clear(): void {
    this.entries.clear();
  }

  stats(): { hits: number; misses: number; size: number } {
    return { hits: this.hits, misses: this.misses, size: this.entries.size };
  }

  private keyOf(flag: Flag, environment: Environment, context: EvaluationContext): string {
    return `${flag.key}|${environment}|${contextKey(context)}`;
  }
}
