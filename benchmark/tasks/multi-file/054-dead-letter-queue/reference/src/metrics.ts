import type { DeadLetter } from './deadletters.js';
import type { Job, JobStatus } from './jobs.js';

export interface QueueStats {
  readonly queued: number;
  /** Queued jobs whose time has come. */
  readonly available: number;
  readonly leased: number;
  readonly completed: number;
  readonly failed: number;
  /** How long the longest-waiting available job has waited; 0 when none is waiting. */
  readonly oldestWaitMs: number;
  readonly deadLetters: number;
}

export function statsOf(jobs: readonly Job[], now: number, letters: readonly DeadLetter[] = []): QueueStats {
  const count = (status: JobStatus): number => jobs.filter((job) => job.status === status).length;
  const available = jobs.filter((job) => job.status === 'queued' && job.availableAt <= now);
  return {
    queued: count('queued'),
    available: available.length,
    leased: count('leased'),
    completed: count('completed'),
    failed: count('failed'),
    oldestWaitMs: available.reduce((oldest, job) => Math.max(oldest, now - job.availableAt), 0),
    deadLetters: letters.length,
  };
}

/** The same counts for each job type, by type name. */
export function statsByType(jobs: readonly Job[], now: number, letters: readonly DeadLetter[] = []): Record<string, QueueStats> {
  const types = [...new Set(jobs.map((job) => job.type))].sort();
  return Object.fromEntries(
    types.map((type) => [
      type,
      statsOf(
        jobs.filter((job) => job.type === type),
        now,
        letters.filter((letter) => letter.type === type),
      ),
    ]),
  );
}
