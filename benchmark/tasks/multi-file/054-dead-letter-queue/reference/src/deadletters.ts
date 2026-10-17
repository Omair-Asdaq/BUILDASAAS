import type { Job } from './jobs.js';

export type DeathReason = 'max_attempts' | 'lease_expired' | 'non_retryable';

/** What is kept of a job that failed for good. */
export interface DeadLetter {
  readonly jobId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly reason: DeathReason;
  readonly diedAt: number;
}

export function deadLetterOf(job: Job, reason: DeathReason, diedAt: number): DeadLetter {
  return {
    jobId: job.id,
    type: job.type,
    payload: job.payload,
    attempts: job.attempts,
    lastError: job.lastError,
    reason,
    diedAt,
  };
}

/** The dead letters, in the order the jobs died. */
export class DeadLetterBox {
  private readonly letters = new Map<string, DeadLetter>();

  add(letter: DeadLetter): void {
    this.letters.delete(letter.jobId);
    this.letters.set(letter.jobId, letter);
  }

  has(jobId: string): boolean {
    return this.letters.has(jobId);
  }

  remove(jobId: string): void {
    this.letters.delete(jobId);
  }

  /** Oldest first, ties in the order they died; only one type's when `type` is given. */
  list(type?: string): DeadLetter[] {
    return [...this.letters.values()]
      .filter((letter) => type === undefined || letter.type === type)
      .sort((a, b) => a.diedAt - b.diedAt);
  }
}
