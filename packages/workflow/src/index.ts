import { Queue, Worker } from 'bullmq';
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
}

export interface WorkflowEngine<TRequest = unknown> {
  start(options: WorkflowStartOptions<TRequest>): Promise<void>;
  signal(runId: string, name: string, payload?: unknown): Promise<void>;
  status(runId: string): Promise<RunStatus>;
}

export const WORKFLOW_QUEUE = 'buildasaas-workflow';

/** BullMQ's default is a single attempt, which loses a failed job instead of retrying it (R36). */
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
  maxRetriesPerRequest: null;
}

export function redisConnection(redisUrl: string): RedisConnection {
  const parsed = new URL(redisUrl);
  const connection: RedisConnection = {
    host: parsed.hostname,
    port: parsed.port === '' ? 6379 : Number(parsed.port),
    maxRetriesPerRequest: null,
  };
  if (parsed.password !== '') {
    connection.password = parsed.password;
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
  try {
    new URL(url);
  } catch {
    throw new Error(`REDIS_URL is not a valid URL (got '${url}')`);
  }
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
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, '$1[redacted]@');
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
      this.queue = new Queue<WorkflowJobData<TRequest>>(queueName, { connection: redisConnection(redisUrl) });
    } catch (error) {
      // Never let a connection error carry the credential-bearing URL into a log.
      const reason = error instanceof Error ? redactSecrets(error.message) : 'unknown error';
      throw new Error(`workflow: failed to create queue for ${redactRedisUrl(redisUrl)}: ${reason}`);
    }
  }

  /** Retries a failed job with exponential backoff rather than dropping it. */
  private retryOptions(): { attempts: number; backoff: { type: 'exponential'; delay: number } } {
    return {
      attempts: this.attempts,
      backoff: { type: 'exponential', delay: this.backoffMs },
    };
  }

  async start(options: WorkflowStartOptions<TRequest>): Promise<void> {
    await this.queue.add(
      'run',
      { runId: options.runId, request: options.request },
      { jobId: options.runId, ...this.retryOptions() },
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
      { jobId: `${runId}-${name}-${Date.now()}`, ...this.retryOptions() },
    );
  }

  /** Registers a repeatable job on this queue (used for scheduled maintenance; see ADR 0009). */
  async schedule(name: string, data: WorkflowJobData<TRequest>, everyMs: number): Promise<void> {
    await this.queue.add(name, data, { repeat: { every: everyMs }, removeOnComplete: true, removeOnFail: 100 });
  }

  /**
   * A run's status. The durable run record is the authority when one is configured, because the queue
   * only knows about *delivery*: a job marked `completed` says nothing about whether the run
   * succeeded, and reading it as `succeeded` was wrong for every run the executor resolved as failed
   * (R60). Without a record, the queue's state is all there is.
   */
  async status(runId: string): Promise<RunStatus> {
    const recorded = await this.resolveRunStatus?.(runId);
    if (recorded !== null && recorded !== undefined) {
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
   * Always on. A worker that cannot stop hammering a broken job is the failure R3 describes, so the
   * breaker is not optional — only its threshold and its trip handler are.
   */
  breaker?: BreakerOptions;
}

export function createWorker<TRequest = unknown>(
  redisUrl: string,
  processor: (data: WorkflowJobData<TRequest>, jobName: string, attempt: number) => Promise<void>,
  options: WorkerOptions = {},
): Worker<WorkflowJobData<TRequest>> {
  const breakerRedis = new Redis(redisConnection(redisUrl));
  const queueName = options.queueName ?? WORKFLOW_QUEUE;
  const breaker = new ConsecutiveFailureBreaker(breakerRedis, {
    namespace: queueName,
    ...(options.breaker ?? {}),
  });

  // A holder, because the handler needs to pause the worker that is constructing it.
  const holder: { worker?: Worker<WorkflowJobData<TRequest>> } = {};
  const worker = new Worker<WorkflowJobData<TRequest>>(
    queueName,
    async (job: Job<WorkflowJobData<TRequest>>) => {
      try {
        // The delivery number is passed through so the executor can record it: without it a
        // redelivery is indistinguishable from a second run in the audit trail (R57).
        await processor(job.data, job.name, job.attemptsMade);
        await breaker.succeeded(job.name);
      } catch (error) {
        const trip = await breaker.failed(job.name);
        if (trip !== null) {
          // Stop consuming: the next attempt is another wasted call on a known-broken job.
          // `true` = do not wait for active jobs, because this job IS the active one.
          await holder.worker?.pause(true);
        }
        throw error;
      }
    },
    {
      connection: redisConnection(redisUrl),
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    },
  );
  holder.worker = worker;

  // The breaker owns its own connection; close it with the worker so the process can exit.
  worker.on('closed', () => {
    breakerRedis.disconnect();
  });

  return worker;
}
