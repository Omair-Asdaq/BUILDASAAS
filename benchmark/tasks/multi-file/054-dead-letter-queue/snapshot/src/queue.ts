import { DEFAULT_BACKOFF, backoffMs, validateBackoff, type BackoffPolicy } from './backoff.js';
import { MINUTE, formatDuration, systemClock, type Clock } from './clock.js';
import { QueueError } from './errors.js';
import { EventLog, type QueueEventType } from './events.js';
import { JobStore, type Job, type JobStatus } from './jobs.js';
import { LEASE_EXPIRED, expireLeases } from './leases.js';
import { statsByType, statsOf, type QueueStats } from './metrics.js';
import { nextJob } from './scheduling.js';

export interface EnqueueOptions {
  readonly priority?: number;
  readonly delayMs?: number;
  readonly maxAttempts?: number;
  readonly idempotencyKey?: string;
}

export interface QueueOptions {
  readonly clock?: Clock;
  readonly backoff?: BackoffPolicy;
  readonly leaseMs?: number;
}

export const JOB_TYPE = /^[a-z]+(\.[a-z_]+)*$/;

export function assertJobType(type: string): void {
  if (!JOB_TYPE.test(type)) {
    throw new QueueError('invalid_job_type', `'${type}' is not a job type like email.send`);
  }
}

function wholeIn(value: number, min: number, max: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new QueueError('invalid_option', `${what} is a whole number from ${String(min)} to ${String(max)}, got ${String(value)}`);
  }
  return value;
}

/** The entry point for producers and workers. */
export class JobQueue {
  readonly events = new EventLog();
  private readonly store = new JobStore();
  private readonly clock: Clock;
  private readonly backoff: BackoffPolicy;
  private readonly leaseMs: number;

  constructor(options: QueueOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.backoff = options.backoff ?? DEFAULT_BACKOFF;
    validateBackoff(this.backoff);
    this.leaseMs = wholeIn(options.leaseMs ?? 5 * MINUTE, 1, Number.MAX_SAFE_INTEGER, 'a lease');
  }

  enqueue(type: string, payload: unknown, options: EnqueueOptions = {}): Job {
    assertJobType(type);
    const priority = wholeIn(options.priority ?? 0, -100, 100, 'a priority');
    const delayMs = wholeIn(options.delayMs ?? 0, 0, Number.MAX_SAFE_INTEGER, 'a delay');
    const maxAttempts = wholeIn(options.maxAttempts ?? 5, 1, 25, 'maxAttempts');
    const key = options.idempotencyKey ?? null;
    const existing = key === null ? undefined : this.store.byKey(key);
    if (existing !== undefined) {
      return existing;
    }
    const now = this.clock.now();
    const job = this.store.create({
      type,
      payload,
      priority,
      status: 'queued',
      attempts: 0,
      maxAttempts,
      availableAt: now + delayMs,
      lease: null,
      lastError: null,
      idempotencyKey: key,
      createdAt: now,
      finishedAt: null,
    });
    this.emit('enqueued', job, delayMs > 0 ? `available in ${formatDuration(delayMs)}` : '');
    return job;
  }

  /** Leases the next job to a worker, of one of `types` when given; undefined when none is available. */
  claim(workerId: string, types?: readonly string[]): Job | undefined {
    this.reap();
    const now = this.clock.now();
    const job = nextJob(this.store.all(), now, types);
    if (job === undefined) {
      return undefined;
    }
    const leased = this.store.put({
      ...job,
      status: 'leased',
      attempts: job.attempts + 1,
      lease: { workerId, expiresAt: now + this.leaseMs },
    });
    this.emit('claimed', leased, `${workerId}, attempt ${String(leased.attempts)} of ${String(leased.maxAttempts)}`);
    return leased;
  }

  /** Extends the lease of a job the worker holds. */
  heartbeat(jobId: string, workerId: string): Job {
    const job = this.leasedBy(jobId, workerId);
    return this.store.put({ ...job, lease: { workerId, expiresAt: this.clock.now() + this.leaseMs } });
  }

  complete(jobId: string, workerId: string): Job {
    const job = this.leasedBy(jobId, workerId);
    const done = this.store.put({ ...job, status: 'completed', lease: null, finishedAt: this.clock.now() });
    this.emit('completed', done, workerId);
    return done;
  }

  /** A failed attempt: back to the queue after the backoff while attempts remain, failed for good on the last. */
  fail(jobId: string, workerId: string, error: string): Job {
    const job = this.leasedBy(jobId, workerId);
    const now = this.clock.now();
    if (job.attempts < job.maxAttempts) {
      const delay = backoffMs(this.backoff, job.attempts);
      const retried = this.store.put({ ...job, status: 'queued', lease: null, lastError: error, availableAt: now + delay });
      this.emit('retried', retried, `${error}; again in ${formatDuration(delay)}`);
      return retried;
    }
    const failed = this.store.put({ ...job, status: 'failed', lease: null, lastError: error, finishedAt: now });
    this.emit('failed', failed, error);
    return failed;
  }

  /** Handles every lease that has run out; returns the jobs it changed. */
  reap(): Job[] {
    return expireLeases(this.store, this.clock.now()).map(({ job, retried }) => {
      this.emit('lease_expired', job, retried ? 'back in the queue' : 'no attempts left');
      if (!retried) {
        this.emit('failed', job, LEASE_EXPIRED);
      }
      return job;
    });
  }

  job(jobId: string): Job {
    return this.store.get(jobId);
  }

  /** The jobs in the order enqueued, only those of a status or type when given. */
  jobs(filter: { status?: JobStatus; type?: string } = {}): Job[] {
    return this.store
      .all()
      .filter((job) => (filter.status === undefined || job.status === filter.status) && (filter.type === undefined || job.type === filter.type));
  }

  stats(): QueueStats {
    this.reap();
    return statsOf(this.store.all(), this.clock.now());
  }

  statsByType(): Record<string, QueueStats> {
    this.reap();
    return statsByType(this.store.all(), this.clock.now());
  }

  private leasedBy(jobId: string, workerId: string): Job {
    this.reap();
    const job = this.store.get(jobId);
    if (job.status !== 'leased' || job.lease?.workerId !== workerId) {
      throw new QueueError('not_leased', `job ${jobId} is not leased to ${workerId}`);
    }
    return job;
  }

  private emit(type: QueueEventType, job: Job, detail: string): void {
    this.events.emit({ type, jobId: job.id, at: this.clock.now(), detail });
  }
}
