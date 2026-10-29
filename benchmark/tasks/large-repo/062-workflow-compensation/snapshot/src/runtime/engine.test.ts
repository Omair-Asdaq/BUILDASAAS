import { describe, expect, it } from 'vitest';
import { workflow } from '../definition/builder.js';
import { HandlerError } from '../errors.js';
import { failing, flaky, recording } from '../testing/fakes.js';
import { testService } from '../testing/setup.js';
import { typesOf } from './history.js';

describe('running a workflow', () => {
  it('runs task steps in order, mapping inputs, and completes with the last output', async () => {
    const { service } = testService();
    const hotel = recording(() => ({ reference: 'H-1' }));
    const flight = recording((input) => ({ booked: input }));
    service.handler('hotel.book', hotel.handler).handler('flight.book', flight.handler);
    service.define(
      workflow('trip')
        .task('book-hotel', 'hotel.book')
        .task('book-flight', 'flight.book', { input: { hotel: '$.steps.book-hotel.output.reference', who: '$.input.name' } })
        .build(),
    );
    const started = service.start('trip', { name: 'Ada' }, { id: 'trip-1' });
    expect(started.status).toBe('running');
    await service.run();
    const done = service.instance('trip-1');
    expect(done.status).toBe('completed');
    expect(done.completed).toEqual(['book-hotel', 'book-flight']);
    expect(done.output).toEqual({ booked: { hotel: 'H-1', who: 'Ada' } });
    expect(hotel.calls[0]?.input).toEqual({ name: 'Ada' });
    expect(typesOf(service.history('trip-1'))).toEqual([
      'workflow.started',
      'step.started',
      'step.completed',
      'step.started',
      'step.completed',
      'workflow.completed',
    ]);
  });

  it('retries a failing step when the clock reaches the backoff, never before', async () => {
    const { service, clock } = testService();
    const call = flaky(2, 'ok');
    service.handler('call', call.handler);
    service.define(workflow('retrying').task('call', 'call', { retry: { maxAttempts: 3, initialDelayMs: 1_000, backoff: 'exponential' } }).build());
    service.start('retrying', null, { id: 'r-1' });
    await service.run();
    expect(call.calls).toHaveLength(1);
    expect(service.instance('r-1').wakeAt).toBe(1_000);
    clock.advance(999);
    await service.run();
    expect(call.calls).toHaveLength(1);
    clock.advance(1);
    await service.run();
    expect(call.calls).toHaveLength(2);
    expect(service.instance('r-1').wakeAt).toBe(3_000);
    clock.advance(2_000);
    await service.run();
    expect(call.calls.map((c) => c.context.attempt)).toEqual([1, 2, 3]);
    expect(service.instance('r-1').status).toBe('completed');
    expect(service.metrics.get('steps.retried')).toBe(2);
  });

  it('fails the instance when a step runs out of attempts, leaving earlier steps completed', async () => {
    const { service, clock } = testService();
    service.handler('ok', recording(() => 1).handler).handler('down', failing('unavailable', 'service down').handler);
    service.define(
      workflow('doomed')
        .task('first', 'ok')
        .task('second', 'down', { retry: { maxAttempts: 2, initialDelayMs: 10, backoff: 'fixed' } })
        .build(),
    );
    service.start('doomed', null, { id: 'd-1' });
    await service.run();
    clock.advance(10);
    await service.run();
    const failed = service.instance('d-1');
    expect(failed.status).toBe('failed');
    expect(failed.failedStep).toBe('second');
    expect(failed.error).toBe('service down');
    expect(failed.steps.map((step) => step.status)).toEqual(['completed', 'failed']);
    expect(typesOf(service.history('d-1')).slice(-2)).toEqual(['step.failed', 'workflow.failed']);
    expect(service.metrics.get('workflows.failed')).toBe(1);
    expect(service.describe('d-1')).toBe('d-1 doomed v1: failed at second (service down)');
  });

  it('fails at once on a non-retryable error', async () => {
    const { service } = testService();
    const card = recording(() => {
      throw new HandlerError('card_declined', 'declined');
    });
    service.handler('charge', card.handler);
    service.define(workflow('pay').task('charge', 'charge', { retry: { maxAttempts: 5, initialDelayMs: 100, backoff: 'fixed', nonRetryable: ['card_declined'] } }).build());
    service.start('pay', null, { id: 'p-1' });
    await service.run();
    expect(card.calls).toHaveLength(1);
    expect(service.instance('p-1').status).toBe('failed');
  });

  it('fails a step whose handler takes longer than its timeout on the clock', async () => {
    const { service, clock } = testService();
    service.handler('slow', () => {
      clock.advance(500);
      return 'late';
    });
    service.define(workflow('timed').task('slow', 'slow', { timeoutMs: 100 }).build());
    service.start('timed', null, { id: 't-1' });
    await service.run();
    expect(service.instance('t-1')).toMatchObject({ status: 'failed', failedStep: 'slow' });
    expect(service.instance('t-1').error).toContain('more than 100 ms');
  });

  it('returns the first instance when started twice with one idempotency key', () => {
    const { service } = testService();
    service.handler('ok', () => null);
    service.define(workflow('once').task('only', 'ok').build());
    const first = service.start('once', 1, { idempotencyKey: 'k' });
    const second = service.start('once', 2, { idempotencyKey: 'k' });
    expect(second.id).toBe(first.id);
    expect(service.store.list()).toHaveLength(1);
  });
});

describe('waiting for signals', () => {
  function approvals() {
    const setup = testService();
    const execute = recording((input) => input);
    setup.service.handler('prepare', () => ({ amount: 5 })).handler('execute', execute.handler);
    setup.service.define(
      workflow('approve')
        .task('prepare', 'prepare')
        .wait('approval', 'approved')
        .task('execute', 'execute', { input: { by: '$.signals.approved.by', amount: '$.steps.prepare.output.amount' } })
        .build(),
    );
    return { ...setup, execute };
  }

  it('suspends at a wait step until its signal, whose payload is the step output', async () => {
    const { service, execute } = approvals();
    service.start('approve', null, { id: 'a-1' });
    await service.run();
    expect(service.instance('a-1').status).toBe('waiting');
    expect(service.describe('a-1')).toBe('a-1 approve v1: waiting at approval');
    service.signal('a-1', 'approved', { by: 'grace' });
    await service.run();
    expect(execute.calls[0]?.input).toEqual({ by: 'grace', amount: 5 });
    expect(service.instance('a-1').steps[1]?.output).toEqual({ by: 'grace' });
    expect(service.instance('a-1').status).toBe('completed');
  });

  it('keeps a signal that arrives before its wait step', async () => {
    const { service } = approvals();
    service.start('approve', null, { id: 'a-2' });
    service.signal('a-2', 'approved', { by: 'early' });
    await service.run();
    expect(service.instance('a-2').status).toBe('completed');
  });

  it('refuses a signal the instance is not waiting for, and any signal once finished', async () => {
    const { service } = approvals();
    service.start('approve', null, { id: 'a-3' });
    await service.run();
    expect(() => service.signal('a-3', 'rejected')).toThrow(expect.objectContaining({ code: 'not_waiting' }));
    service.signal('a-3', 'approved', { by: 'x' });
    await service.run();
    expect(() => service.signal('a-3', 'approved')).toThrow(expect.objectContaining({ code: 'not_waiting' }));
  });

  it('cancels a waiting instance, and refuses to cancel it again', async () => {
    const { service } = approvals();
    service.start('approve', null, { id: 'a-4' });
    await service.run();
    expect(service.cancel('a-4').status).toBe('cancelled');
    expect(typesOf(service.history('a-4')).at(-1)).toBe('workflow.cancelled');
    expect(service.metrics.get('workflows.cancelled')).toBe(1);
    expect(() => service.cancel('a-4')).toThrow(expect.objectContaining({ code: 'not_cancellable' }));
    await service.run();
    expect(service.instance('a-4').status).toBe('cancelled');
  });

  it('cancels a running instance between retries, and the retry never runs', async () => {
    const { service, clock } = testService();
    const call = flaky(5, 'ok');
    service.handler('call', call.handler);
    service.define(workflow('patient').task('call', 'call', { retry: { maxAttempts: 9, initialDelayMs: 50, backoff: 'fixed' } }).build());
    service.start('patient', null, { id: 'c-1' });
    await service.run();
    service.cancel('c-1');
    clock.advance(1_000);
    await service.run();
    expect(call.calls).toHaveLength(1);
    expect(service.instance('c-1')).toMatchObject({ status: 'cancelled', wakeAt: null });
  });
});

describe('durability', () => {
  it('lets an engine built over the same store carry on with a pending retry', async () => {
    const first = testService();
    first.service.handler('call', flaky(1, 'done').handler);
    const definition = workflow('resumable').task('call', 'call', { retry: { maxAttempts: 2, initialDelayMs: 200, backoff: 'fixed' } }).build();
    first.service.define(definition);
    first.service.start('resumable', null, { id: 'z-1' });
    await first.service.run();
    const second = testService(first.store, first.clock);
    const call = recording(() => 'second engine');
    second.service.handler('call', call.handler);
    second.service.define(definition);
    first.clock.advance(200);
    await second.service.run();
    expect(call.calls.map((c) => c.context.attempt)).toEqual([2]);
    expect(second.service.instance('z-1')).toMatchObject({ status: 'completed', output: 'second engine' });
  });
});
