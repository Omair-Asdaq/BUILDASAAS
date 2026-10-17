import { describe, expect, it } from 'vitest';

import { backoffMs, describeBackoff } from './backoff.js';
import { HOUR, MINUTE, ManualClock, SECOND, formatDuration } from './clock.js';
import { QueueError } from './errors.js';
import { describeJob } from './jobs.js';
import { JobQueue } from './queue.js';
import { Runner } from './runner.js';
import { Scheduler } from './scheduler.js';

const T0 = Date.UTC(2026, 2, 14, 9);

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof QueueError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a QueueError');
}

function setup(leaseMs?: number): { clock: ManualClock; queue: JobQueue } {
  const clock = new ManualClock(T0);
  return { clock, queue: new JobQueue({ clock, backoff: { baseMs: 10 * SECOND, capMs: HOUR }, leaseMs }) };
}

describe('backoff', () => {
  it('doubles from the base, up to the cap', () => {
    const policy = { baseMs: 10 * SECOND, capMs: MINUTE };
    expect([1, 2, 3, 4, 5].map((attempts) => backoffMs(policy, attempts))).toEqual([10_000, 20_000, 40_000, 60_000, 60_000]);
    expect(describeBackoff(policy, 4)).toBe('10s, 20s, 40s');
    expect([formatDuration(90 * SECOND), formatDuration(HOUR), formatDuration(0), formatDuration(250)]).toEqual([
      '1m30s',
      '1h',
      '0s',
      '250ms',
    ]);
  });
});

describe('enqueueing', () => {
  it('checks the type and options, and honours idempotency keys', () => {
    const { queue } = setup();
    const job = queue.enqueue('email.send', { to: 'kim' }, { idempotencyKey: 'welcome-kim' });
    expect(job).toMatchObject({ id: 'job_1', status: 'queued', attempts: 0, maxAttempts: 5, priority: 0, availableAt: T0 });
    expect(queue.enqueue('email.send', { to: 'someone else' }, { idempotencyKey: 'welcome-kim' })).toBe(job);
    expect(refusal(() => queue.enqueue('Email', {}))).toBe('invalid_job_type');
    for (const options of [{ priority: 101 }, { priority: 1.5 }, { delayMs: -1 }, { maxAttempts: 0 }, { maxAttempts: 26 }]) {
      expect(refusal(() => queue.enqueue('email.send', {}, options))).toBe('invalid_option');
    }
    expect(queue.jobs()).toHaveLength(1);
    expect(describeJob(job)).toBe('job_1 email.send (queued, attempt 0 of 5)');
  });
});

describe('claiming', () => {
  it('takes the highest priority, then the longest available, and waits for a delay', () => {
    const { queue, clock } = setup();
    const a = queue.enqueue('email.send', { to: 'a' });
    const b = queue.enqueue('email.send', { to: 'b' }, { priority: 5 });
    const c = queue.enqueue('email.send', { to: 'c' }, { priority: 5, delayMs: MINUTE });
    expect(queue.claim('w1')?.id).toBe(b.id);
    expect(queue.claim('w1')?.id).toBe(a.id);
    expect(queue.claim('w1')).toBeUndefined();
    clock.advance(MINUTE);
    expect(queue.claim('w2')).toMatchObject({
      id: c.id,
      status: 'leased',
      attempts: 1,
      lease: { workerId: 'w2', expiresAt: T0 + 6 * MINUTE },
    });
  });

  it('takes only the types asked for', () => {
    const { queue } = setup();
    queue.enqueue('email.send', {});
    const report = queue.enqueue('report.build', {});
    expect(queue.claim('w1', ['report.build'])?.id).toBe(report.id);
    expect(queue.claim('w1', ['report.build'])).toBeUndefined();
  });
});

describe('reporting back', () => {
  it('lets only the lease holder complete a job', () => {
    const { queue, clock } = setup();
    const job = queue.enqueue('email.send', {});
    expect(refusal(() => queue.complete(job.id, 'w1'))).toBe('not_leased');
    queue.claim('w1');
    expect(refusal(() => queue.complete(job.id, 'w2'))).toBe('not_leased');
    clock.advance(SECOND);
    expect(queue.complete(job.id, 'w1')).toMatchObject({ status: 'completed', lease: null, finishedAt: T0 + SECOND });
    expect(refusal(() => queue.complete('job_9', 'w1'))).toBe('unknown_job');
  });

  it('retries a failed attempt after the backoff, then fails for good', () => {
    const { queue, clock } = setup();
    const job = queue.enqueue('report.build', { id: 7 }, { maxAttempts: 3 });
    queue.claim('w1');
    expect(queue.fail(job.id, 'w1', 'timeout')).toMatchObject({
      status: 'queued',
      attempts: 1,
      lastError: 'timeout',
      availableAt: T0 + 10 * SECOND,
    });
    expect(queue.claim('w1')).toBeUndefined();
    clock.advance(10 * SECOND);
    queue.claim('w1');
    expect(queue.fail(job.id, 'w1', 'timeout').availableAt).toBe(T0 + 30 * SECOND);
    clock.advance(20 * SECOND);
    queue.claim('w1');
    expect(queue.fail(job.id, 'w1', 'disk full')).toMatchObject({
      status: 'failed',
      attempts: 3,
      lastError: 'disk full',
      finishedAt: T0 + 30 * SECOND,
    });
    expect(
      queue.events
        .list(job.id)
        .slice(0, 7)
        .map((event) => event.type),
    ).toEqual(['enqueued', 'claimed', 'retried', 'claimed', 'retried', 'claimed', 'failed']);
    expect(queue.events.list(job.id)[2]?.detail).toBe('timeout; again in 10s');
    expect(refusal(() => queue.fail(job.id, 'w1', 'again'))).toBe('not_leased');
  });
});

describe('leases', () => {
  it('put a job back when they run out, and fail it on its last attempt', () => {
    const { queue, clock } = setup(30 * SECOND);
    const job = queue.enqueue('report.build', {}, { maxAttempts: 2 });
    queue.claim('w1');
    clock.advance(30 * SECOND);
    expect(queue.claim('w2')).toMatchObject({ id: job.id, attempts: 2, lastError: 'lease expired' });
    expect(refusal(() => queue.complete(job.id, 'w1'))).toBe('not_leased');
    clock.advance(30 * SECOND);
    expect(queue.reap().map((expired) => expired.id)).toEqual([job.id]);
    expect(queue.job(job.id)).toMatchObject({ status: 'failed', lastError: 'lease expired', finishedAt: T0 + MINUTE });
    expect(queue.events.list(job.id).map((event) => event.type)).toContain('lease_expired');
  });

  it('last longer with a heartbeat', () => {
    const { queue, clock } = setup(30 * SECOND);
    const job = queue.enqueue('report.build', {});
    queue.claim('w1');
    clock.advance(20 * SECOND);
    queue.heartbeat(job.id, 'w1');
    clock.advance(20 * SECOND);
    expect(queue.complete(job.id, 'w1').status).toBe('completed');
  });
});

describe('stats', () => {
  it('count jobs by status, and the longest wait', () => {
    const { queue, clock } = setup();
    queue.enqueue('email.send', {});
    queue.enqueue('email.send', {});
    queue.enqueue('report.build', {}, { delayMs: MINUTE });
    queue.claim('w1');
    clock.advance(30 * SECOND);
    expect(queue.stats()).toMatchObject({ queued: 2, available: 1, leased: 1, completed: 0, failed: 0, oldestWaitMs: 30 * SECOND });
    expect(queue.statsByType()['report.build']).toMatchObject({ queued: 1, available: 0 });
  });
});

describe('the runner', () => {
  it('runs handlers, completing or failing their jobs', () => {
    const { queue } = setup();
    const runner = new Runner(queue);
    const sent: string[] = [];
    runner.register('email.send', (payload) => {
      const { to } = payload as { to: string };
      if (to === 'bad') {
        throw new Error('mailbox unavailable');
      }
      sent.push(to);
    });
    queue.enqueue('email.send', { to: 'a' });
    queue.enqueue('email.send', { to: 'bad' }, { maxAttempts: 1 });
    queue.enqueue('report.build', {});
    expect(runner.drain('w1')).toBe(2);
    expect(sent).toEqual(['a']);
    expect(queue.jobs({ type: 'email.send' }).map((job) => [job.status, job.lastError])).toEqual([
      ['completed', null],
      ['failed', 'mailbox unavailable'],
    ]);
    expect(queue.jobs({ status: 'queued' }).map((job) => job.type)).toEqual(['report.build']);
    expect(runner.runOnce('w1')).toBeUndefined();
    expect(refusal(() => runner.register('Bad Type', () => undefined))).toBe('invalid_job_type');
  });
});

describe('the scheduler', () => {
  it('enqueues each slot once, and only the latest of the slots it missed', () => {
    const { queue, clock } = setup();
    const scheduler = new Scheduler(queue, clock);
    scheduler.add('nightly-report', 'report.build', { kind: 'nightly' }, HOUR, { priority: 3 });
    expect(scheduler.tick().map((job) => job.idempotencyKey)).toEqual([`nightly-report@${String(T0)}`]);
    expect(scheduler.tick()).toEqual([]);
    clock.advance(HOUR - 1);
    expect(scheduler.tick()).toEqual([]);
    clock.advance(1);
    expect(scheduler.tick()).toMatchObject([
      { type: 'report.build', priority: 3, idempotencyKey: `nightly-report@${String(T0 + HOUR)}` },
    ]);
    clock.advance(3 * HOUR + 5 * MINUTE);
    expect(scheduler.tick().map((job) => job.idempotencyKey)).toEqual([`nightly-report@${String(T0 + 4 * HOUR)}`]);
    expect(scheduler.describe()).toEqual(['nightly-report: report.build every 1h, next at 2026-03-14T14:00:00.000Z, 2 missed']);
    expect(refusal(() => scheduler.add('nightly-report', 'report.build', {}, HOUR))).toBe('invalid_option');
    expect(refusal(() => scheduler.add('fast', 'report.build', {}, 500))).toBe('invalid_option');
    scheduler.remove('nightly-report');
    expect(scheduler.describe()).toEqual([]);
    expect(queue.jobs({ type: 'report.build' })).toHaveLength(3);
  });
});

describe('events', () => {
  it('reach subscribers until they stop listening', () => {
    const { queue } = setup();
    const heard: string[] = [];
    const stop = queue.events.subscribe((event) => heard.push(`${event.type} ${event.jobId}`));
    queue.enqueue('email.send', {}, { delayMs: 90 * SECOND });
    stop();
    queue.enqueue('email.send', {});
    expect(heard).toEqual(['enqueued job_1']);
    expect(queue.events.list('job_1')[0]?.detail).toBe('available in 1m30s');
  });
});
