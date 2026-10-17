import { describe, expect, it } from 'vitest';
import { workflow } from '../definition/builder.js';
import { failing, flaky } from '../testing/fakes.js';
import { testService } from '../testing/setup.js';
import { backup, restore } from './backup.js';
import { replay, verify } from './replay.js';
import { MemoryStore } from './store.js';

describe('the store', () => {
  it('refuses to save a copy older than the stored one', () => {
    const { service, store } = testService();
    service.handler('h', () => null);
    service.define(workflow('w').task('a', 'h').build());
    service.start('w', null, { id: 'w-1' });
    const one = store.load('w-1');
    const two = store.load('w-1');
    store.save(one);
    expect(() => store.save(two)).toThrow(expect.objectContaining({ code: 'invalid_record' }));
  });

  it('replays a history to the state the instance was saved in', async () => {
    const { service, clock } = testService();
    service.handler('ok', () => 1).handler('flaky', flaky(1, 2).handler).handler('down', failing().handler);
    service.define(
      workflow('w')
        .task('a', 'ok')
        .task('b', 'flaky', { retry: { maxAttempts: 2, initialDelayMs: 1, backoff: 'fixed' } })
        .task('c', 'down')
        .build(),
    );
    service.start('w', null, { id: 'w-1' });
    await service.run();
    clock.advance(1);
    await service.run();
    const history = service.history('w-1');
    expect(replay(history)).toMatchObject({ status: 'failed', completed: ['a', 'b'], attempts: { a: 1, b: 2, c: 1 }, failedStep: 'c' });
    expect(verify(service.instance('w-1'), history)).toEqual([]);
  });

  it('restores a backup into a store a new engine can run from', async () => {
    const first = testService();
    first.service.handler('h', () => 'x');
    const definition = workflow('w').task('a', 'h').wait('go', 'go').task('b', 'h').build();
    first.service.define(definition);
    first.service.start('w', null, { id: 'w-1' });
    await first.service.run();
    const copy = new MemoryStore();
    expect(restore(JSON.parse(JSON.stringify(backup(first.store))), copy)).toBe(1);
    expect(copy.history('w-1')).toEqual(first.store.history('w-1'));
    const second = testService(copy, first.clock);
    second.service.handler('h', () => 'y');
    second.service.define(definition);
    second.service.signal('w-1', 'go');
    await second.service.run();
    expect(second.service.instance('w-1')).toMatchObject({ status: 'completed', output: 'y' });
    expect(() => restore(backup(first.store), copy)).toThrow(/empty store/);
  });
});
