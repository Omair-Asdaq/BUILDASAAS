import { describe, expect, it } from 'vitest';
import { workflow } from '../definition/builder.js';
import { failing } from '../testing/fakes.js';
import { testService } from '../testing/setup.js';
import { countByStatus, findInstances, waitingLongerThan } from './queries.js';
import { workflowStats } from './stats.js';

async function mixed() {
  const setup = testService();
  const { service } = setup;
  service.handler('ok', () => 1).handler('down', failing().handler);
  service.define(workflow('good').task('a', 'ok').build());
  service.define(workflow('bad').task('a', 'down').build());
  service.define(workflow('slow').task('a', 'ok').wait('w', 'go').build());
  service.start('good', null, { id: 'g-1' });
  service.start('good', null, { id: 'g-2' });
  service.start('bad', null, { id: 'b-1' });
  service.start('slow', null, { id: 's-1' });
  await service.run();
  return setup;
}

describe('queries', () => {
  it('counts instances by status', async () => {
    const { store } = await mixed();
    expect(countByStatus(store)).toMatchObject({ running: 0, waiting: 1, completed: 2, failed: 1, cancelled: 0 });
  });

  it('finds instances by status and workflow', async () => {
    const { store } = await mixed();
    expect(findInstances(store, { status: 'completed' }).map((i) => i.id)).toEqual(['g-1', 'g-2']);
    expect(findInstances(store, { status: ['failed', 'waiting'] }).map((i) => i.id)).toEqual(['b-1', 's-1']);
    expect(findInstances(store, { workflow: 'slow' }).map((i) => i.id)).toEqual(['s-1']);
  });

  it('lists instances that have waited too long', async () => {
    const { store, clock } = await mixed();
    expect(waitingLongerThan(store, clock, 1_000)).toEqual([]);
    clock.advance(1_001);
    expect(waitingLongerThan(store, clock, 1_000).map((i) => i.id)).toEqual(['s-1']);
  });

  it('works out per-workflow success ratios', async () => {
    const { store } = await mixed();
    const stats = workflowStats(store);
    expect(stats.map((s) => s.workflow)).toEqual(['bad', 'good', 'slow']);
    expect(stats[0]).toMatchObject({ instances: 1, finished: 1, completed: 0, successRatio: 0 });
    expect(stats[1]).toMatchObject({ instances: 2, completed: 2, successRatio: 1, meanAttempts: 1 });
    expect(stats[2]).toMatchObject({ finished: 0, successRatio: null });
  });
});
