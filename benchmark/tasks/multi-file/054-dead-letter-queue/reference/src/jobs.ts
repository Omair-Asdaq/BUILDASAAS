import { QueueError } from './errors.js';

export type JobStatus = 'queued' | 'leased' | 'completed' | 'failed';

export interface Lease {
  readonly workerId: string;
  readonly expiresAt: number;
}

export interface Job {
  readonly id: string;
  readonly type: string;
  readonly payload: unknown;
  readonly priority: number;
  readonly status: JobStatus;
  /** Attempts started so far. */
  readonly attempts: number;
  readonly maxAttempts: number;
  /** Not claimed before this time. */
  readonly availableAt: number;
  readonly lease: Lease | null;
  readonly lastError: string | null;
  readonly idempotencyKey: string | null;
  readonly createdAt: number;
  /** When it completed or failed for good. */
  readonly finishedAt: number | null;
  /** Its place in the order jobs were enqueued, from 1. */
  readonly seq: number;
}

export type NewJob = Omit<Job, 'id' | 'seq'>;

/** Every job, with an index from idempotency key to job. */
export class JobStore {
  private readonly jobs = new Map<string, Job>();
  private readonly keys = new Map<string, string>();
  private seq = 0;

  create(fields: NewJob): Job {
    this.seq += 1;
    const job: Job = { ...fields, id: `job_${String(this.seq)}`, seq: this.seq };
    this.jobs.set(job.id, job);
    if (job.idempotencyKey !== null) {
      this.keys.set(job.idempotencyKey, job.id);
    }
    return job;
  }

  get(id: string): Job {
    const job = this.jobs.get(id);
    if (job === undefined) {
      throw new QueueError('unknown_job', `there is no job '${id}'`);
    }
    return job;
  }

  byKey(key: string): Job | undefined {
    const id = this.keys.get(key);
    return id === undefined ? undefined : this.jobs.get(id);
  }

  put(job: Job): Job {
    this.jobs.set(job.id, job);
    return job;
  }

  /** Forgets a job, and frees its idempotency key. */
  delete(id: string): void {
    const job = this.get(id);
    this.jobs.delete(id);
    if (job.idempotencyKey !== null && this.keys.get(job.idempotencyKey) === id) {
      this.keys.delete(job.idempotencyKey);
    }
  }

  /** Every job, in the order enqueued. */
  all(): Job[] {
    return [...this.jobs.values()];
  }
}

/** `job_3 email.send (queued, attempt 1 of 5)`. */
export function describeJob(job: Job): string {
  return `${job.id} ${job.type} (${job.status}, attempt ${String(job.attempts)} of ${String(job.maxAttempts)})`;
}
