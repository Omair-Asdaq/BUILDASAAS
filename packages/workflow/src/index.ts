import { DelayedError, Queue, Worker } from 'bullmq';
import type { Job } from 'bullmq';
import { Redis } from 'ioredis';
import type { RunStatus } from '@buildasaas/shared-types';

import { ConsecutiveFailureBreaker } from './breaker.js';
import type { BreakerOptions } from './breaker.js';

export * from './breaker.js';

export interface WorkflowStartOptions<TRequest = unknown> {
  runId: string;
  /**
   * The immutable request for this run. It is carried in the job data so a consumer needs nothing
   * the producer wrote to a projection — the worker cannot race a write it never depends on
   * (ADR 0010).
   */
  request: TRequest;
  /** Original producer policy when redispatching a durable pending request. */
  jobOptions?: WorkflowJobOptions;
}

export interface WorkflowEngine<TRequest = unknown> {
  /** Recovery submits the same run ID again; implementations must deduplicate retained job IDs. */
  start(options: WorkflowStartOptions<TRequest>): Promise<void>;
  /** Retry settings to persist with a pending request, when the engine exposes them. */
  getJobOptions?(): WorkflowJobOptions;
  /** Queue identity persisted with pending requests for correctly scoped recovery. */
  getQueueName?(): string;
  /** Jobs another consumer currently holds. Used by a boot-time drain check; absent means unprobeable. */
  countActive?(): Promise<number>;
  /** Consumers currently connected to this queue. Same purpose, and equally optional. */
  countWorkers?(): Promise<number>;
  signal(runId: string, name: string, payload?: unknown): Promise<void>;
  status(runId: string): Promise<RunStatus>;
}

export const WORKFLOW_QUEUE = 'buildasaas-workflow';

/** BullMQ's default is a single attempt, which loses a failed job instead of retrying it (R36). */
/** How long a job refused by an open breaker waits before it is offered again. */
export const BREAKER_HOLD_MS = 60_000;

export const DEFAULT_JOB_ATTEMPTS = 3;
export const DEFAULT_BACKOFF_MS = 1_000;

export interface WorkflowJobOptions {
  /** Attempts per job, including the first. Must be at least 1. */
  attempts?: number;
  /** Exponential backoff base, in milliseconds. */
  backoffMs?: number;
}

/**
 * Resolves a run's **true** outcome from the durable record, when the deployment keeps one.
 *
 * Injected rather than imported: the control plane must not depend on the database (ADR 0010), so the
 * application supplies a function and the engine stays free of any store. Returning `null` means there
 * is no record for that run, and the queue's own delivery state is all there is to report.
 */
export type RunStatusResolver = (runId: string) => Promise<RunStatus | null>;

export interface WorkflowEngineOptions {
  resolveRunStatus?: RunStatusResolver;
}

export interface WorkflowJobData<TRequest = unknown> {
  runId: string;
  name?: string;
  payload?: unknown;
  /** The immutable job request, carried rather than looked up (ADR 0010). */
  request?: TRequest;
}

/** BullMQ/ioredis connection settings. `maxRetriesPerRequest: null` is required for workers. */
export interface RedisConnection {
  host: string;
  port: number;
  password?: string;
  username?: string;
  db?: number;
  /** Present only for `rediss://`, so a TLS URL is never silently downgraded to plaintext. */
  tls?: object;
  maxRetriesPerRequest: null;
}

function parseRedisUrl(url: string): URL {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('REDIS_URL is not a valid URL'); }
  if ((parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') || parsed.hostname === '') {
    throw new Error('REDIS_URL must use the redis or rediss scheme with a host');
  }
  return parsed;
}

export function redisConnection(redisUrl: string): RedisConnection {
  const parsed = parseRedisUrl(redisUrl);
  // `URL.hostname` keeps the brackets around an IPv6 literal; ioredis wants the bare address.
  const connection: RedisConnection = {
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    port: parsed.port === '' ? 6379 : Number(parsed.port),
    maxRetriesPerRequest: null,
  };
  if (!Number.isInteger(connection.port) || connection.port <= 0) {
    throw new Error(`workflow: REDIS_URL port must be a positive integer (got '${parsed.port}')`);
  }
  try {
    // URL exposes encoded userinfo, whereas ioredis connection options expect decoded values.
    if (parsed.password !== '') connection.password = decodeURIComponent(parsed.password);
    if (parsed.username !== '') connection.username = decodeURIComponent(parsed.username);
  } catch {
    throw new Error('workflow: REDIS_URL contains invalid credential encoding');
  }
  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    const db = Number(parsed.pathname.replace(/^\//, ''));
    if (!Number.isInteger(db) || db < 0) {
      throw new Error(
        `workflow: REDIS_URL db path must be a non-negative integer (got '${parsed.pathname}')`,
      );
    }
    connection.db = db;
  }
  // Preserve the scheme: dropping it made `rediss://` connect over plaintext.
  if (parsed.protocol === 'rediss:') {
    connection.tls = {};
  }
  return connection;
}

/**
 * The Redis URL, required, and rejected unless it parses — a malformed URL would otherwise surface
 * later as an opaque connection error on the first job.
 */
export function loadRedisUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = (env.REDIS_URL ?? '').trim();
  if (url === '') {
    throw new Error('REDIS_URL is required (e.g. redis://localhost:6379)');
  }
  // Never echo the raw URL: it may carry a password, and this message reaches a log.
  parseRedisUrl(url);
  return url;
}

/** Redact credentials from any URL before it can reach a log or an error message. */
export function redactRedisUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.username !== '') {
      parsed.username = '***';
    }
    if (parsed.password !== '') {
      parsed.password = '***';
    }
    return parsed.toString();
  } catch {
    return 'redis://[redacted]';
  }
}

/** Strip `scheme://user:pass@` credentials out of arbitrary text (error messages included). */
export function redactSecrets(text: string): string {
  // `[^\s@]+` (not `[^\s@/]+`) because a password may itself contain a slash.
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s@]+@/gi, '$1[redacted]@');
}

const STATE_MAP: Record<string, RunStatus> = {
  waiting: 'pending',
  delayed: 'pending',
  prioritized: 'pending',
  'waiting-children': 'pending',
  active: 'running',
  completed: 'succeeded',
  failed: 'failed',
};

/**
 * Bounded job retention. The old `removeOnComplete: true` deleted a finished job the instant it
 * completed, which also erased the only thing `status()` can fall back to when no run record is
 * configured — `status()` reads the queue job's state, so a just-finished run read back as `pending`.
 * Keeping completed jobs for a day (and failed ones for a week), capped by count, bounds the keyspace
 * without making a run's own delivery state unreadable.
 */
const JOB_RETENTION = {
  removeOnComplete: { age: 86_400, count: 5_000 },
  removeOnFail: { age: 604_800, count: 5_000 },
} as const;

/** Durable control plane backed by BullMQ over Redis (ADR 0002 fallback). */
export class BullMqEngine<TRequest = unknown> implements WorkflowEngine<TRequest> {
  private readonly queue: Queue<WorkflowJobData<TRequest>>;
  private readonly attempts: number;
  private readonly backoffMs: number;
  private readonly resolveRunStatus: RunStatusResolver | undefined;

  constructor(
    redisUrl: string,
    queueName: string = WORKFLOW_QUEUE,
    jobOptions: WorkflowJobOptions = {},
    options: WorkflowEngineOptions = {},
  ) {
    this.attempts = jobOptions.attempts ?? DEFAULT_JOB_ATTEMPTS;
    this.backoffMs = jobOptions.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.resolveRunStatus = options.resolveRunStatus;
    if (!Number.isInteger(this.attempts) || this.attempts < 1) {
      throw new Error(`workflow: attempts must be a positive integer (got ${this.attempts})`);
    }
    if (!Number.isInteger(this.backoffMs) || this.backoffMs < 0) {
      throw new Error(`workflow: backoffMs must be a non-negative integer (got ${this.backoffMs})`);
    }
    try {
      this.queue = new Queue<WorkflowJobData<TRequest>>(queueName, {
        connection: redisConnection(redisUrl),
      });
    } catch (error) {
      // Never let a connection error carry the credential-bearing URL into a log.
      const reason = error instanceof Error ? redactSecrets(error.message) : 'unknown error';
      throw new Error(
        `workflow: failed to create queue for ${redactRedisUrl(redisUrl)}: ${reason}`,
      );
    }
  }

  /** Retries a failed job with exponential backoff rather than dropping it. */
  private retryOptions(options: WorkflowJobOptions = {}): { attempts: number; backoff: { type: 'exponential'; delay: number } } {
    const attempts = options.attempts ?? this.attempts;
    const backoffMs = options.backoffMs ?? this.backoffMs;
    if (!Number.isInteger(attempts) || attempts < 1 || !Number.isInteger(backoffMs) || backoffMs < 0) {
      throw new Error('workflow: invalid retry settings for dispatch');
    }
    return {
      attempts,
      backoff: { type: 'exponential', delay: backoffMs },
    };
  }

  getJobOptions(): WorkflowJobOptions {
    return { attempts: this.attempts, backoffMs: this.backoffMs };
  }

  getQueueName(): string {
    return this.queue.name;
  }

  /**
   * Jobs that some consumer is holding right now. A boot-time drain check reads this: an `active`
   * job means another worker (possibly an older build) is executing, or a dead one still holds the
   * lock until it expires.
   */
  async countActive(): Promise<number> {
    return this.queue.getActiveCount();
  }

  /**
   * Consumers currently connected to this queue. `getWorkers` reads the Redis client list, so a
   * killed worker disappears with its socket; a worker that is merely idle is still counted, which is
   * what makes "drain the old generation first" checkable.
   */
  async countWorkers(): Promise<number> {
    return this.queue.getWorkersCount();
  }

  async start(options: WorkflowStartOptions<TRequest>): Promise<void> {
    await this.queue.add(
      'run',
      { runId: options.runId, request: options.request },
      { jobId: options.runId, ...this.retryOptions(options.jobOptions), ...JOB_RETENTION },
    );
  }

  /**
   * Signals are intentionally repeatable, so the job id stays unique per call: two deliberate
   * signals with the same name must both run. Duplicated *effects* from a redelivered signal are
   * caught by the effect ledger instead (R6/R7), which is why this does not need a content hash.
   */
  async signal(runId: string, name: string, payload?: unknown): Promise<void> {
    await this.queue.add(
      name,
      { runId, name, ...(payload === undefined ? {} : { payload }) },
      {
        jobId: `${runId}-${name}-${Date.now()}`,
        ...this.retryOptions(),
        ...JOB_RETENTION,
      },
    );
  }

  /** Registers a repeatable job on this queue (used for scheduled maintenance; see ADR 0009). */
  async schedule(name: string, data: WorkflowJobData<TRequest>, everyMs: number): Promise<void> {
    await this.queue.add(name, data, { repeat: { every: everyMs }, ...JOB_RETENTION });
  }

  /**
   * A run's status. The durable run record is the authority when one is configured, because the queue
   * only knows about *delivery*: a job marked `completed` says nothing about whether the run
   * succeeded, and reading it as `succeeded` was wrong for every run the executor resolved as failed
   * (R60). When no resolver is configured, this reports queue delivery state only.
   */
  async status(runId: string): Promise<RunStatus> {
    if (this.resolveRunStatus !== undefined) {
      let recorded: RunStatus | null;
      try {
        recorded = await this.resolveRunStatus(runId);
      } catch {
        // The database error can contain connection details; fail closed without exposing them.
        throw new Error('run status unavailable');
      }
      if (recorded === null) {
        throw new Error(`run '${runId}' not found`);
      }
      return recorded;
    }

    const job = await this.queue.getJob(runId);
    if (job === undefined) {
      return 'pending';
    }
    const state = await job.getState();
    return STATE_MAP[state] ?? 'pending';
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}

export interface WorkerOptions {
  queueName?: string;
  concurrency?: number;
  /**
   * BullMQ's job-lock and stall-detection timings, in milliseconds. Exposed so an operator — and the
   * crash-recovery test — can shorten the window in which a dead worker's job is still locked. The
   * defaults are BullMQ's own (30s each); `stalledInterval` must not be below `lockDuration`.
   */
  lockDuration?: number;
  stalledInterval?: number;
  maxStalledCount?: number;
  /**
   * Always on. A worker that cannot stop hammering a broken job is the failure R3 describes, so the
   * breaker is not optional — only its threshold and its trip handler are.
   */
  breaker?: BreakerOptions;
}

export function createWorker<TRequest = unknown>(
  redisUrl: string,
  processor: (
    data: WorkflowJobData<TRequest>,
    jobName: string,
    attempt: number,
    maxAttempts: number,
  ) => Promise<void>,
  options: WorkerOptions = {},
): Worker<WorkflowJobData<TRequest>> {
  let breakerRedis: Redis;
  try {
    breakerRedis = new Redis(redisConnection(redisUrl));
  } catch (error) {
    // Never let a connection error carry the credential-bearing URL into a log.
    const reason = error instanceof Error ? redactSecrets(error.message) : 'unknown error';
    throw new Error(
      `workflow: failed to create breaker connection for ${redactRedisUrl(redisUrl)}: ${reason}`,
    );
  }
  const queueName = options.queueName ?? WORKFLOW_QUEUE;
  const breaker = new ConsecutiveFailureBreaker(breakerRedis, {
    namespace: queueName,
    ...(options.breaker ?? {}),
  });

  const worker = new Worker<WorkflowJobData<TRequest>>(
    queueName,
    async (job: Job<WorkflowJobData<TRequest>>, token?: string) => {
      // Scope the short-circuit to the tripped job name. A refused job is *delayed*, not failed:
      // failing it would burn its retries and lose the run for the whole trip window. One job per
      // probe interval is let through (half-open), so a success can close the breaker.
      if ((await breaker.tripped(job.name)) && !(await breaker.claimProbe(job.name))) {
        await job.moveToDelayed(Date.now() + BREAKER_HOLD_MS, token);
        throw new DelayedError();
      }
      try {
        // The delivery number is passed through so the executor can record it: without it a
        // redelivery is indistinguishable from a second run in the audit trail (R57).
        await processor(job.data, job.name, job.attemptsMade, job.opts.attempts ?? 1);
        await breaker.succeeded(job.name);
      } catch (error) {
        // Counted once per job, on its last delivery: every run shares the job name, so counting
        // each retry would let one bad run (3 deliveries) trip the breaker for every other run.
        const attempts = job.opts.attempts ?? 1;
        if (job.attemptsMade + 1 >= attempts) {
          await breaker.failed(job.name);
        }
        throw error;
      }
    },
    {
      connection: redisConnection(redisUrl),
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      ...(options.lockDuration === undefined ? {} : { lockDuration: options.lockDuration }),
      ...(options.stalledInterval === undefined ? {} : { stalledInterval: options.stalledInterval }),
      ...(options.maxStalledCount === undefined ? {} : { maxStalledCount: options.maxStalledCount }),
    },
  );

  // The breaker owns its own connection; close it with the worker so the process can exit.
  worker.on('closed', () => {
    breakerRedis.disconnect();
  });

  return worker;
}
