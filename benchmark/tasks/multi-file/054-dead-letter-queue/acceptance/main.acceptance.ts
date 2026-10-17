// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { HOUR, MINUTE, ManualClock, SECOND } from '../snapshot/src/clock.js';
import * as errors from '../snapshot/src/errors.js';
import { JobQueue } from '../snapshot/src/queue.js';
import { Runner } from '../snapshot/src/runner.js';

const T0 = Date.UTC(2026, 2, 14, 9);

interface Letter {
  jobId: string;
  type: string;
  payload: unknown;
  attempts: number;
  lastError: string | null;
  reason: string;
  diedAt: number;
}

type DeadLettering = JobQueue & {
  fail(jobId: string, workerId: string, error: string, options?: { retryable?: boolean }): ReturnType<JobQueue['fail']>;
  deadLetters(type?: string): Letter[];
  redrive(jobId: string): ReturnType<JobQueue['job']>;
  redriveAll(type?: string): number;
  purgeDeadLetters(olderThanMs: number): number;
};

const PermanentError = (errors as unknown as Record<string, new (message: string) => Error>)['PermanentError'];

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof errors.QueueError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a QueueError');
}

function setup(): { clock: ManualClock; queue: DeadLettering } {
  const clock = new ManualClock(T0);
  const queue = new JobQueue({ clock, backoff: { baseMs: 10 * SECOND, capMs: HOUR }, leaseMs: 30 * SECOND }) as DeadLettering;
  return { clock, queue };
}

/** Enqueues a one-attempt job, claims it and fails it now. */
function dies(queue: DeadLettering, type: string, error = 'boom', idempotencyKey?: string): string {
  const job = queue.enqueue(type, { type }, { maxAttempts: 1, idempotencyKey });
  const claimed = queue.claim('w1');
  if (claimed?.id !== job.id) {
    throw new Error(`expected to claim ${job.id}`);
  }
  queue.fail(job.id, 'w1', error);
  return job.id;
}

describe('dead letters', () => {
  it('are kept for a job that used up its attempts', () => {
    const { queue, clock } = setup();
    const job = queue.enqueue('email.send', { to: 'kim' }, { maxAttempts: 2 });
    queue.claim('w1');
    queue.fail(job.id, 'w1', 'smtp 451');
    expect(queue.deadLetters()).toEqual([]);
    clock.advance(10 * SECOND);
    queue.claim('w1');
    queue.fail(job.id, 'w1', 'smtp 550');
    expect(queue.job(job.id)).toMatchObject({ status: 'failed', attempts: 2, lastError: 'smtp 550' });
    expect(queue.deadLetters()).toEqual([
      {
        jobId: job.id,
        type: 'email.send',
        payload: { to: 'kim' },
        attempts: 2,
        lastError: 'smtp 550',
        reason: 'max_attempts',
        diedAt: T0 + 10 * SECOND,
      },
    ]);
    expect(
      queue.events
        .list(job.id)
        .slice(-2)
        .map((event) => [event.type, event.detail]),
    ).toEqual([
      ['failed', 'smtp 550'],
      ['dead_lettered', 'max_attempts'],
    ]);
  });

  it('are kept for a job whose lease ran out on its last attempt', () => {
    const { queue, clock } = setup();
    const job = queue.enqueue('report.build', { id: 7 }, { maxAttempts: 2 });
    queue.claim('w1');
    clock.advance(30 * SECOND);
    queue.claim('w2');
    clock.advance(30 * SECOND);
    queue.reap();
    expect(queue.deadLetters()).toEqual([
      {
        jobId: job.id,
        type: 'report.build',
        payload: { id: 7 },
        attempts: 2,
        lastError: 'lease expired',
        reason: 'lease_expired',
        diedAt: T0 + MINUTE,
      },
    ]);
    expect(queue.events.list(job.id).at(-1)).toMatchObject({ type: 'dead_lettered', detail: 'lease_expired' });
  });

  it('are kept at once for a failure that is not worth retrying', () => {
    const { queue } = setup();
    const job = queue.enqueue('email.send', { to: 'nobody' });
    queue.claim('w1');
    expect(queue.fail(job.id, 'w1', 'no such mailbox', { retryable: false })).toMatchObject({ status: 'failed', attempts: 1 });
    expect(queue.deadLetters()).toMatchObject([{ jobId: job.id, reason: 'non_retryable', attempts: 1, lastError: 'no such mailbox' }]);
    const other = queue.enqueue('email.send', { to: 'kim' });
    queue.claim('w1');
    expect(queue.fail(other.id, 'w1', 'busy', { retryable: true })).toMatchObject({ status: 'queued' });
    expect(queue.deadLetters()).toHaveLength(1);
  });

  it('are kept at once when a handler throws a PermanentError', () => {
    const { queue } = setup();
    const runner = new Runner(queue);
    runner.register('email.send', (payload) => {
      const { to } = payload as { to: string };
      if (to === 'nobody') {
        throw new PermanentError('no such mailbox');
      }
      if (to === 'busy') {
        throw new Error('try later');
      }
    });
    const a = queue.enqueue('email.send', { to: 'nobody' });
    const b = queue.enqueue('email.send', { to: 'busy' });
    expect(runner.drain('w1')).toBe(2);
    expect(queue.job(a.id)).toMatchObject({ status: 'failed', lastError: 'no such mailbox' });
    expect(queue.job(b.id)).toMatchObject({ status: 'queued', lastError: 'try later' });
    expect(queue.deadLetters().map((letter) => [letter.jobId, letter.reason])).toEqual([[a.id, 'non_retryable']]);
    expect(new PermanentError('x')).toBeInstanceOf(Error);
  });

  it('are listed oldest first, and by type', () => {
    const { queue, clock } = setup();
    const send = dies(queue, 'email.send');
    clock.advance(MINUTE);
    const build = dies(queue, 'report.build');
    clock.advance(MINUTE);
    const send2 = dies(queue, 'email.send');
    expect(queue.deadLetters().map((letter) => [letter.jobId, letter.diedAt - T0])).toEqual([
      [send, 0],
      [build, MINUTE],
      [send2, 2 * MINUTE],
    ]);
    expect(queue.deadLetters('email.send').map((letter) => letter.jobId)).toEqual([send, send2]);
    expect(queue.deadLetters('nothing.here')).toEqual([]);
    expect(queue.stats()).toMatchObject({ failed: 3, deadLetters: 3 });
    expect(queue.statsByType()['email.send']).toMatchObject({ failed: 2, deadLetters: 2 });
    expect(queue.statsByType()['report.build']).toMatchObject({ deadLetters: 1 });
  });
});

describe('redriving', () => {
  it('puts a dead job back as if new, under its id and key, and it can die again', () => {
    const { queue, clock } = setup();
    const id = dies(queue, 'email.send', 'smtp 550', 'welcome-kim');
    clock.advance(MINUTE);
    expect(queue.redrive(id)).toMatchObject({
      id,
      status: 'queued',
      attempts: 0,
      lastError: null,
      lease: null,
      finishedAt: null,
      availableAt: T0 + MINUTE,
      idempotencyKey: 'welcome-kim',
    });
    expect(queue.deadLetters()).toEqual([]);
    expect(queue.stats()).toMatchObject({ failed: 0, deadLetters: 0, queued: 1 });
    expect(queue.enqueue('email.send', {}, { idempotencyKey: 'welcome-kim' }).id).toBe(id);
    expect(queue.claim('w1')).toMatchObject({ id, attempts: 1 });
    queue.fail(id, 'w1', 'smtp 550 again');
    expect(queue.deadLetters()).toMatchObject([{ jobId: id, diedAt: T0 + MINUTE, lastError: 'smtp 550 again' }]);
    expect(queue.events.list(id).map((event) => event.type)).toEqual([
      'enqueued',
      'claimed',
      'failed',
      'dead_lettered',
      'redriven',
      'claimed',
      'failed',
      'dead_lettered',
    ]);
  });

  it('refuses a job that is not dead', () => {
    const { queue } = setup();
    const job = queue.enqueue('email.send', {});
    expect(refusal(() => queue.redrive(job.id))).toBe('not_dead');
    queue.claim('w1');
    expect(refusal(() => queue.redrive(job.id))).toBe('not_dead');
    queue.complete(job.id, 'w1');
    expect(refusal(() => queue.redrive(job.id))).toBe('not_dead');
    expect(refusal(() => queue.redrive('job_404'))).toBe('unknown_job');
  });

  it('redrives every dead letter, or every one of a type', () => {
    const { queue, clock } = setup();
    dies(queue, 'email.send');
    clock.advance(MINUTE);
    dies(queue, 'report.build');
    clock.advance(MINUTE);
    dies(queue, 'email.send');
    expect(queue.redriveAll('email.send')).toBe(2);
    expect(queue.deadLetters().map((letter) => letter.type)).toEqual(['report.build']);
    expect(queue.jobs({ status: 'queued' }).map((job) => job.type)).toEqual(['email.send', 'email.send']);
    expect(queue.redriveAll()).toBe(1);
    expect(queue.redriveAll()).toBe(0);
    expect(queue.stats()).toMatchObject({ queued: 3, failed: 0, deadLetters: 0 });
  });
});

describe('purging', () => {
  it('deletes old dead letters and their jobs, freeing their keys', () => {
    const { queue, clock } = setup();
    const old = dies(queue, 'email.send', 'boom', 'k-old');
    clock.advance(2 * HOUR);
    const recent = dies(queue, 'email.send');
    clock.advance(30 * MINUTE);
    expect(queue.purgeDeadLetters(HOUR)).toBe(1);
    expect(queue.deadLetters().map((letter) => letter.jobId)).toEqual([recent]);
    expect(refusal(() => queue.job(old))).toBe('unknown_job');
    expect(refusal(() => queue.redrive(old))).toBe('unknown_job');
    expect(queue.enqueue('email.send', {}, { idempotencyKey: 'k-old' }).id).not.toBe(old);
    expect(queue.purgeDeadLetters(30 * MINUTE)).toBe(1);
    expect(queue.deadLetters()).toEqual([]);
    expect(queue.events.list(recent).at(-1)?.type).toBe('purged');
    for (const bad of [-1, 1.5]) {
      expect(refusal(() => queue.purgeDeadLetters(bad))).toBe('invalid_option');
    }
    expect(queue.stats()).toMatchObject({ failed: 0, deadLetters: 0, queued: 1 });
  });
});

describe('what already held still holds', () => {
  it('retries with backoff and completes as before', () => {
    const { queue, clock } = setup();
    const job = queue.enqueue('email.send', {}, { maxAttempts: 3 });
    queue.claim('w1');
    expect(queue.fail(job.id, 'w1', 'x')).toMatchObject({ status: 'queued', availableAt: T0 + 10 * SECOND });
    clock.advance(10 * SECOND);
    queue.claim('w1');
    queue.complete(job.id, 'w1');
    expect(queue.job(job.id).status).toBe('completed');
    expect(queue.stats()).toMatchObject({ completed: 1, failed: 0 });
  });
});
