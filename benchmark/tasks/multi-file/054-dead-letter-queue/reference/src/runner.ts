import { PermanentError } from './errors.js';
import { assertJobType, type JobQueue } from './queue.js';
import type { Job } from './jobs.js';

/** Does a job's work; throwing fails the attempt, and throwing a `PermanentError` fails the job for good. */
export type Handler = (payload: unknown, job: Job) => void;

/** Runs jobs through the handlers registered for their types. */
export class Runner {
  private readonly queue: JobQueue;
  private readonly handlers = new Map<string, Handler>();

  constructor(queue: JobQueue) {
    this.queue = queue;
  }

  register(type: string, handler: Handler): void {
    assertJobType(type);
    this.handlers.set(type, handler);
  }

  /** Claims one job of a registered type and runs it; returns the job as it ended, or undefined if none was available. */
  runOnce(workerId: string): Job | undefined {
    const job = this.queue.claim(workerId, [...this.handlers.keys()]);
    if (job === undefined) {
      return undefined;
    }
    const handler = this.handlers.get(job.type);
    try {
      handler?.(job.payload, job);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.queue.fail(job.id, workerId, message, { retryable: !(error instanceof PermanentError) });
    }
    return this.queue.complete(job.id, workerId);
  }

  /** Runs jobs until none is available; returns how many ran. */
  drain(workerId: string): number {
    let ran = 0;
    while (this.runOnce(workerId) !== undefined) {
      ran += 1;
    }
    return ran;
  }
}
