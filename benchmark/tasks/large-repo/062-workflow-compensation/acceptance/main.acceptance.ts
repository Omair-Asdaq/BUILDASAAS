// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import {
  HandlerError,
  ManualClock,
  MemoryStore,
  WorkflowService,
  countByStatus,
  definitionFromJson,
  definitionToJson,
  failing,
  flaky,
  isFinished,
  ofType,
  recording,
  replay,
  typesOf,
  verify,
  workflow,
} from '../snapshot/src/index.js';

type Recorder = ReturnType<typeof recording>;

function setup(store = new MemoryStore(), clock = new ManualClock(0)) {
  return { service: new WorkflowService({ store, clock }), store, clock };
}

interface TripOptions {
  flightCancel?: Recorder;
  hotelCancel?: Recorder;
  charge?: Recorder;
  flightRetry?: object;
  flightCompensationRetry?: object;
  hotelCompensationRetry?: object;
  name?: string;
}

/**
 * book-hotel (undone by hotel.cancel), rent-car (no compensation), book-flight (undone by flight.cancel), then
 * charge, which is declined unless told otherwise.
 */
function trip(service: WorkflowService, options: TripOptions = {}) {
  const order: string[] = [];
  const flightCancel = options.flightCancel ?? recording(() => 'flight undone');
  const hotelCancel = options.hotelCancel ?? recording(() => 'hotel undone');
  const charge = options.charge ?? failing('card_declined', 'card declined');
  const name = options.name ?? 'trip';
  const tag = (label: string, handler: Recorder['handler']): Recorder['handler'] => (input, context) => {
    order.push(label);
    return handler(input, context);
  };
  service
    .handler(`${name}.hotel.book`, () => ({ reference: 'H-1' }))
    .handler(`${name}.hotel.cancel`, tag('hotel', hotelCancel.handler))
    .handler(`${name}.car.rent`, () => ({ car: 'C-9' }))
    .handler(`${name}.flight.book`, () => ({ flight: 'F-7' }))
    .handler(`${name}.flight.cancel`, tag('flight', flightCancel.handler))
    .handler(`${name}.charge`, charge.handler);
  service.define(
    workflow(name)
      .task('book-hotel', `${name}.hotel.book`, {
        compensate: `${name}.hotel.cancel`,
        ...(options.hotelCompensationRetry === undefined ? {} : { compensationRetry: options.hotelCompensationRetry }),
      } as never)
      .task('rent-car', `${name}.car.rent`)
      .task('book-flight', `${name}.flight.book`, {
        input: { hotel: '$.steps.book-hotel.output.reference' },
        compensate: `${name}.flight.cancel`,
        ...(options.flightRetry === undefined ? {} : { retry: options.flightRetry }),
        ...(options.flightCompensationRetry === undefined ? {} : { compensationRetry: options.flightCompensationRetry }),
      } as never)
      .task('charge', `${name}.charge`)
      .build(),
  );
  return { order, flightCancel, hotelCancel, charge };
}

function compensationEvents(service: WorkflowService, id: string) {
  const types = typesOf(service.history(id));
  return types.slice(types.indexOf('workflow.compensating'));
}

describe('compensating a failed workflow', () => {
  it('undoes the completed steps that declare a compensation, newest first, and ends compensated', async () => {
    const { service } = setup();
    const { order } = trip(service);
    const started = service.start('trip', { traveller: 'Ada' }, { id: 't-1' });
    expect(started.compensation).toBeNull();
    await service.run();
    const done = service.instance('t-1');
    expect(done.status).toBe('compensated');
    expect(order).toEqual(['flight', 'hotel']);
    expect(done.failedStep).toBe('charge');
    expect(done.error).toBe('card declined');
    expect(done.completed).toEqual(['book-hotel', 'rent-car', 'book-flight']);
  });

  it("calls a compensation with the step's input and output and the failure, in the step's context", async () => {
    const { service } = setup();
    const { flightCancel, hotelCancel } = trip(service);
    service.start('trip', null, { id: 't-1' });
    await service.run();
    expect(flightCancel.calls).toHaveLength(1);
    expect(flightCancel.calls[0]?.input).toEqual({ input: { hotel: 'H-1' }, output: { flight: 'F-7' }, reason: 'card declined' });
    expect(flightCancel.calls[0]?.context).toMatchObject({ instanceId: 't-1', workflow: 'trip', step: 'book-flight', attempt: 1 });
    expect(hotelCancel.calls[0]?.input).toEqual({ input: null, output: { reference: 'H-1' }, reason: 'card declined' });
    expect(hotelCancel.calls[0]?.context).toMatchObject({ step: 'book-hotel', attempt: 1 });
  });

  it('records the compensation in the history, in order', async () => {
    const { service } = setup();
    trip(service);
    service.start('trip', null, { id: 't-1' });
    await service.run();
    expect(compensationEvents(service, 't-1')).toEqual([
      'workflow.compensating',
      'compensation.started',
      'compensation.completed',
      'compensation.skipped',
      'compensation.started',
      'compensation.completed',
      'workflow.compensated',
    ]);
    const history = service.history('t-1');
    expect(ofType(history, 'workflow.compensating' as never)[0]?.detail).toEqual({ reason: 'card declined', failedStep: 'charge' });
    expect(ofType(history, 'compensation.started' as never).map((event) => event.detail)).toEqual([
      expect.objectContaining({ step: 'book-flight', attempt: 1 }),
      expect.objectContaining({ step: 'book-hotel', attempt: 1 }),
    ]);
    expect(ofType(history, 'compensation.skipped' as never)[0]?.detail).toMatchObject({ step: 'rent-car' });
    expect(ofType(history, 'compensation.completed' as never)[1]?.detail).toMatchObject({ step: 'book-hotel', attempt: 1 });
    expect(typesOf(history)).not.toContain('workflow.failed');
  });

  it('keeps a summary of what was compensated and skipped', async () => {
    const { service } = setup();
    trip(service);
    service.start('trip', null, { id: 't-1' });
    await service.run();
    expect(service.instance('t-1').compensation).toEqual({
      reason: 'card declined',
      failedStep: 'charge',
      compensated: ['book-flight', 'book-hotel'],
      skipped: ['rent-car'],
      failed: null,
    });
  });

  it('fails exactly as before when no completed step declares a compensation', async () => {
    const { service } = setup();
    const undo = recording(() => null);
    service.handler('ok', () => 1).handler('down', failing('unavailable', 'down').handler).handler('undo', undo.handler);
    service.define(workflow('plain').task('first', 'ok').task('second', 'down').task('third', 'ok', { compensate: 'undo' } as never).build());
    service.start('plain', null, { id: 'p-1' });
    await service.run();
    const failed = service.instance('p-1');
    expect(failed).toMatchObject({ status: 'failed', failedStep: 'second', error: 'down', compensation: null });
    expect(typesOf(service.history('p-1')).slice(-2)).toEqual(['step.failed', 'workflow.failed']);
    expect(undo.calls).toHaveLength(0);
    expect(service.metrics.get('workflows.failed')).toBe(1);
  });

  it('skips a completed wait step', async () => {
    const { service } = setup();
    const release = recording(() => null);
    service.handler('reserve', () => 'R').handler('release', release.handler).handler('ship', failing('unavailable', 'no trucks').handler);
    service.define(workflow('order').task('reserve', 'reserve', { compensate: 'release' } as never).wait('confirm', 'confirmed').task('ship', 'ship').build());
    service.start('order', null, { id: 'o-1' });
    await service.run();
    service.signal('o-1', 'confirmed', { ok: true });
    await service.run();
    expect(service.instance('o-1').compensation).toEqual({
      reason: 'no trucks',
      failedStep: 'ship',
      compensated: ['reserve'],
      skipped: ['confirm'],
      failed: null,
    });
    expect(release.calls[0]?.input).toEqual({ input: null, output: 'R', reason: 'no trucks' });
  });
});

describe('retrying compensations', () => {
  it('retries a compensation under its policy when the clock reaches the backoff', async () => {
    const { service, clock } = setup();
    const { flightCancel, hotelCancel } = trip(service, {
      flightCancel: flaky(1, 'undone'),
      flightCompensationRetry: { maxAttempts: 3, initialDelayMs: 500, backoff: 'fixed' },
    });
    service.start('trip', null, { id: 't-1' });
    await service.run();
    expect(service.instance('t-1').status).toBe('compensating');
    expect(service.instance('t-1').wakeAt).toBe(500);
    expect(flightCancel.calls).toHaveLength(1);
    expect(hotelCancel.calls).toHaveLength(0);
    clock.advance(499);
    await service.run();
    expect(flightCancel.calls).toHaveLength(1);
    clock.advance(1);
    await service.run();
    expect(flightCancel.calls.map((call) => call.context.attempt)).toEqual([1, 2]);
    expect(hotelCancel.calls).toHaveLength(1);
    expect(service.instance('t-1').status).toBe('compensated');
    const history = service.history('t-1');
    expect(ofType(history, 'compensation.retrying' as never).map((event) => event.detail)).toEqual([
      expect.objectContaining({ step: 'book-flight', attempt: 1 }),
    ]);
    expect(compensationEvents(service, 't-1').slice(0, 5)).toEqual([
      'workflow.compensating',
      'compensation.started',
      'compensation.retrying',
      'compensation.started',
      'compensation.completed',
    ]);
    expect(ofType(history, 'compensation.completed' as never)[0]?.detail).toMatchObject({ step: 'book-flight', attempt: 2 });
  });

  it("falls back to the step's own retry policy", async () => {
    const { service, clock } = setup();
    const { flightCancel } = trip(service, {
      flightCancel: failing('unavailable', 'still down'),
      flightRetry: { maxAttempts: 2, initialDelayMs: 100, backoff: 'fixed' },
    });
    service.start('trip', null, { id: 't-1' });
    await service.run();
    expect(flightCancel.calls).toHaveLength(1);
    expect(service.instance('t-1')).toMatchObject({ status: 'compensating', wakeAt: 100 });
    clock.advance(100);
    await service.run();
    expect(flightCancel.calls).toHaveLength(2);
    expect(service.instance('t-1').status).toBe('compensation_failed');
  });

  it('stops at a compensation that fails for good', async () => {
    const { service } = setup();
    const { flightCancel, hotelCancel } = trip(service, {
      flightCancel: recording(() => {
        throw new HandlerError('gone', 'already flown');
      }),
      flightCompensationRetry: { maxAttempts: 5, initialDelayMs: 10, backoff: 'fixed', nonRetryable: ['gone'] },
    });
    service.start('trip', null, { id: 't-1' });
    await service.run();
    const stopped = service.instance('t-1');
    expect(stopped.status).toBe('compensation_failed');
    expect(flightCancel.calls).toHaveLength(1);
    expect(hotelCancel.calls).toHaveLength(0);
    expect(stopped.compensation).toEqual({ reason: 'card declined', failedStep: 'charge', compensated: [], skipped: [], failed: 'book-flight' });
    expect(compensationEvents(service, 't-1')).toEqual([
      'workflow.compensating',
      'compensation.started',
      'compensation.failed',
      'workflow.compensation_failed',
    ]);
    expect(ofType(service.history('t-1'), 'compensation.failed' as never)[0]?.detail).toMatchObject({ step: 'book-flight', attempt: 1 });
  });

  it('counts compensations and compensated workflows', async () => {
    const { service } = setup();
    trip(service);
    trip(service, {
      name: 'bad-trip',
      hotelCancel: recording(() => {
        throw new HandlerError('gone', 'too late');
      }),
      hotelCompensationRetry: { maxAttempts: 1, initialDelayMs: 0, backoff: 'fixed' },
    });
    service.start('trip', null, { id: 't-1' });
    service.start('bad-trip', null, { id: 't-2' });
    await service.run();
    expect(service.instance('t-2').status).toBe('compensation_failed');
    expect(service.metrics.get('compensations.completed')).toBe(3);
    expect(service.metrics.get('compensations.failed')).toBe(1);
    expect(service.metrics.get('workflows.compensated')).toBe(1);
  });
});

describe('cancelling', () => {
  function order(service: WorkflowService) {
    const release = recording(() => 'released');
    const call = flaky(9, 'ok');
    service
      .handler('reserve', () => 'R')
      .handler('release', release.handler)
      .handler('ship', () => 'shipped')
      .handler('call', call.handler);
    service.define(workflow('order').task('reserve', 'reserve', { compensate: 'release' } as never).wait('confirm', 'confirmed').task('ship', 'ship').build());
    service.define(
      workflow('calling')
        .task('reserve', 'reserve', { compensate: 'release' } as never)
        .task('call', 'call', { retry: { maxAttempts: 9, initialDelayMs: 50, backoff: 'fixed' } })
        .build(),
    );
    service.define(workflow('late').wait('confirm', 'confirmed').task('reserve', 'reserve', { compensate: 'release' } as never).build());
    return { release, call };
  }

  it('compensates a waiting instance with reason cancelled, then ends cancelled', async () => {
    const { service } = setup();
    const { release } = order(service);
    service.start('order', null, { id: 'o-1' });
    await service.run();
    expect(service.cancel('o-1').status).toBe('compensating');
    expect(ofType(service.history('o-1'), 'workflow.compensating' as never)[0]?.detail).toEqual({ reason: 'cancelled', failedStep: null });
    await service.run();
    const cancelled = service.instance('o-1');
    expect(cancelled.status).toBe('cancelled');
    expect(release.calls[0]?.input).toEqual({ input: null, output: 'R', reason: 'cancelled' });
    expect(cancelled.compensation).toEqual({ reason: 'cancelled', failedStep: null, compensated: ['reserve'], skipped: [], failed: null });
    expect(typesOf(service.history('o-1')).slice(-2)).toEqual(['compensation.completed', 'workflow.cancelled']);
    expect(service.metrics.get('workflows.compensated')).toBe(0);
  });

  it('compensates a running instance between retries, and the retry never runs', async () => {
    const { service, clock } = setup();
    const { release, call } = order(service);
    service.start('calling', null, { id: 'c-1' });
    await service.run();
    expect(service.instance('c-1').wakeAt).toBe(50);
    expect(service.cancel('c-1').status).toBe('compensating');
    await service.run();
    clock.advance(1_000);
    await service.run();
    expect(call.calls).toHaveLength(1);
    expect(release.calls).toHaveLength(1);
    expect(service.instance('c-1').status).toBe('cancelled');
  });

  it('cancels as before when nothing completed declares a compensation', async () => {
    const { service } = setup();
    const { release } = order(service);
    service.start('late', null, { id: 'l-1' });
    await service.run();
    const cancelled = service.cancel('l-1');
    expect(cancelled).toMatchObject({ status: 'cancelled', compensation: null });
    expect(typesOf(service.history('l-1'))).not.toContain('workflow.compensating');
    expect(release.calls).toHaveLength(0);
  });

  it('refuses to cancel an instance that is compensating or has compensated', async () => {
    const { service, clock } = setup();
    trip(service, { flightCancel: flaky(1, 'undone'), flightCompensationRetry: { maxAttempts: 2, initialDelayMs: 500, backoff: 'fixed' } });
    service.start('trip', null, { id: 't-1' });
    await service.run();
    expect(service.instance('t-1').status).toBe('compensating');
    expect(() => service.cancel('t-1')).toThrow(expect.objectContaining({ code: 'not_cancellable' }));
    expect(() => service.signal('t-1', 'anything')).toThrow(expect.objectContaining({ code: 'not_waiting' }));
    clock.advance(500);
    await service.run();
    expect(service.instance('t-1').status).toBe('compensated');
    expect(() => service.cancel('t-1')).toThrow(expect.objectContaining({ code: 'not_cancellable' }));
  });
});

describe('durability, statuses and replay', () => {
  it('lets a new engine over the same store continue a compensation without repeating one', async () => {
    const store = new MemoryStore();
    const clock = new ManualClock(0);
    const first = setup(store, clock);
    trip(first.service, { hotelCancel: flaky(1, 'undone'), hotelCompensationRetry: { maxAttempts: 2, initialDelayMs: 1_000, backoff: 'fixed' } });
    first.service.start('trip', null, { id: 't-1' });
    await first.service.run();
    expect(store.load('t-1')).toMatchObject({ status: 'compensating', compensation: { compensated: ['book-flight'], skipped: ['rent-car'] } });
    const second = setup(store, clock);
    const { flightCancel, hotelCancel } = trip(second.service, { hotelCompensationRetry: { maxAttempts: 2, initialDelayMs: 1_000, backoff: 'fixed' } });
    clock.advance(1_000);
    await second.service.run();
    expect(flightCancel.calls).toHaveLength(0);
    expect(hotelCancel.calls.map((call) => call.context.attempt)).toEqual([2]);
    expect(second.service.instance('t-1').compensation).toMatchObject({ compensated: ['book-flight', 'book-hotel'], skipped: ['rent-car'] });
    expect(second.service.instance('t-1').status).toBe('compensated');
  });

  it('treats compensated and compensation_failed as finished, and counts the new statuses', async () => {
    expect([isFinished('compensated' as never), isFinished('compensation_failed' as never), isFinished('compensating' as never)]).toEqual([
      true,
      true,
      false,
    ]);
    const { service, store } = setup();
    trip(service);
    trip(service, { name: 'slow-trip', flightCancel: flaky(1, 'undone'), flightCompensationRetry: { maxAttempts: 2, initialDelayMs: 500, backoff: 'fixed' } });
    trip(service, { name: 'bad-trip', flightCancel: failing('gone', 'gone') });
    service.start('trip', null);
    service.start('slow-trip', null);
    service.start('bad-trip', null);
    await service.run();
    expect(countByStatus(store)).toMatchObject({ compensating: 1, compensated: 1, compensation_failed: 1, failed: 0 });
  });

  it('declares compensations through the builder, validates them, and keeps them in JSON', () => {
    const policy = { maxAttempts: 2, initialDelayMs: 5, backoff: 'fixed' };
    const definition = workflow('w').task('a', 'h', { compensate: 'undo', compensationRetry: policy } as never).build();
    expect(definition.steps[0]).toMatchObject({ compensate: 'undo', compensationRetry: policy });
    expect(definitionFromJson(definitionToJson(definition)).steps[0]).toMatchObject({ compensate: 'undo', compensationRetry: policy });
    const { service } = setup();
    service.handler('h', () => null);
    expect(() => service.define(definition)).toThrow(expect.objectContaining({ code: 'unknown_handler' }));
    service.handler('undo', () => null);
    const bad = workflow('w').task('a', 'h', { compensate: 'undo', compensationRetry: { maxAttempts: 0, initialDelayMs: 0, backoff: 'fixed' } } as never).build();
    expect(() => service.define(bad)).toThrow(expect.objectContaining({ code: 'invalid_definition' }));
    expect(service.define(definition).name).toBe('w');
  });

  it('replays every way a compensation can end to the stored status', async () => {
    const { service } = setup();
    trip(service);
    trip(service, { name: 'bad-trip', flightCancel: failing('gone', 'gone') });
    order(service);
    service.start('trip', null, { id: 'a' });
    service.start('bad-trip', null, { id: 'b' });
    service.start('order', null, { id: 'c' });
    await service.run();
    service.cancel('c');
    await service.run();
    for (const [id, status] of [
      ['a', 'compensated'],
      ['b', 'compensation_failed'],
      ['c', 'cancelled'],
    ] as const) {
      const instance = service.instance(id);
      const history = service.history(id);
      expect(instance.status).toBe(status);
      expect(replay(history).status).toBe(status);
      expect(verify(instance, history)).toEqual([]);
    }

    function order(target: WorkflowService) {
      target.handler('reserve', () => 'R').handler('release', () => null).handler('ship', () => null);
      target.define(workflow('order').task('reserve', 'reserve', { compensate: 'release' } as never).wait('confirm', 'confirmed').task('ship', 'ship').build());
    }
  });
});
