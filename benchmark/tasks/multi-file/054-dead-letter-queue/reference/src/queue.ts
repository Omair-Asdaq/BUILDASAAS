import { DEFAULT_BACKOFF, backoffMs, validateBackoff, type BackoffPolicy } from './backoff.js';
import { MINUTE, formatDuration, systemClock, type Clock } from './clock.js';
import { DeadLetterBox, deadLetterOf, type DeadLetter, type DeathReason } from './deadletters.js';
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

export interface FailOptions {
  /** False fails the job for good at once, whatever attempts remain. */
  readonly retryable?: boolean;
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
  private readonly letters = new DeadLetterBox();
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

  /**
   * A failed attempt: back to the queue after the backoff while attempts remain, failed for good on the last
   * or when it is not retryable.
   */
  fail(jobId: string, workerId: string, error: string, options: FailOptions = {}): Job {
    const job = this.leasedBy(jobId, workerId);
    const now = this.clock.now();
    const retryable = options.retryable !== false;
    if (retryable && job.attempts < job.maxAttempts) {
      const delay = backoffMs(this.backoff, job.attempts);
      const retried = this.store.put({ ...job, status: 'queued', lease: null, lastError: error, availableAt: now + delay });
      this.emit('retried', retried, `${error}; again in ${formatDuration(delay)}`);
      return retried;
    }
    const failed = this.store.put({ ...job, status: 'failed', lease: null, lastError: error, finishedAt: now });
    this.emit('failed', failed, error);
    this.bury(failed, retryable ? 'max_attempts' : 'non_retryable');
    return failed;
  }

  /** Handles every lease that has run out; returns the jobs it changed. */
  reap(): Job[] {
    return expireLeases(this.store, this.clock.now()).map(({ job, retried }) => {
      this.emit('lease_expired', job, retried ? 'back in the queue' : 'no attempts left');
      if (!retried) {
        this.emit('failed', job, LEASE_EXPIRED);
        this.bury(job, 'lease_expired');
      }
      return job;
    });
  }

  /** The dead letters, oldest first; only one type's when `type` is given. */
  deadLetters(type?: string): DeadLetter[] {
    return this.letters.list(type);
  }

  /** Puts a failed job back as if new: no attempts, no error, available now. */
  redrive(jobId: string): Job {
    const job = this.store.get(jobId);
    if (job.status !== 'failed') {
      throw new QueueError('not_dead', `job ${jobId} is ${job.status}, not failed`);
    }
    const now = this.clock.now();
    const redriven = this.store.put({
      ...job,
      status: 'queued',
      attempts: 0,
      lastError: null,
      lease: null,
      finishedAt: null,
      availableAt: now,
    });
    this.letters.remove(jobId);
    this.emit('redriven', redriven, '');
    return redriven;
  }

  /** Redrives every dead letter, or every one of a type, oldest first; returns how many. */
  redriveAll(type?: string): number {
    const letters = this.letters.list(type);
    for (const letter of letters) {
      this.redrive(letter.jobId);
    }
    return letters.length;
  }

  /** Deletes the dead letters that died at least `olderThanMs` ago, and their jobs; returns how many. */
  purgeDeadLetters(olderThanMs: number): number {
    wholeIn(olderThanMs, 0, Number.MAX_SAFE_INTEGER, 'an age');
    const cutoff = this.clock.now() - olderThanMs;
    const old = this.letters.list().filter((letter) => letter.diedAt <= cutoff);
    for (const letter of old) {
      this.letters.remove(letter.jobId);
      this.store.delete(letter.jobId);
      this.events.emit({ type: 'purged', jobId: letter.jobId, at: this.clock.now(), detail: letter.reason });
    }
    return old.length;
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
    return statsOf(this.store.all(), this.clock.now(), this.letters.list());
  }

  statsByType(): Record<string, QueueStats> {
    this.reap();
    return statsByType(this.store.all(), this.clock.now(), this.letters.list());
  }

  private bury(job: Job, reason: DeathReason): void {
    this.letters.add(deadLetterOf(job, reason, this.clock.now()));
    this.emit('dead_lettered', job, reason);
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
