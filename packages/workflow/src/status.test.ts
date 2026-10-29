import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getJob } = vi.hoisted(() => ({ getJob: vi.fn() }));
vi.mock('bullmq', () => ({
  Queue: class {
    getJob = getJob;
    close = () => Promise.resolve();
  },
}));

import { BullMqEngine } from './index.js';

describe('authoritative run status', () => {
  beforeEach(() => {
    getJob.mockReset();
    getJob.mockResolvedValue({ getState: () => Promise.resolve('completed') });
  });

  it('does not substitute queue success when the run store is unavailable', async () => {
    const engine = new BullMqEngine('redis://localhost:6379', 'test', {}, {
      resolveRunStatus: () => Promise.reject(new Error('database unavailable')),
    });
    await expect(engine.status('run-1')).rejects.toThrow('run status unavailable');
    expect(getJob).not.toHaveBeenCalled();
  });

  it('does not synthesize a run state when the authoritative record is absent', async () => {
    const engine = new BullMqEngine('redis://localhost:6379', 'test', {}, {
      resolveRunStatus: () => Promise.resolve(null),
    });
    await expect(engine.status('missing')).rejects.toThrow(/not found/i);
    expect(getJob).not.toHaveBeenCalled();
  });

  it('returns the persisted failure even when queue delivery completed', async () => {
    const engine = new BullMqEngine('redis://localhost:6379', 'test', {}, {
      resolveRunStatus: () => Promise.resolve('failed'),
    });
    await expect(engine.status('run-1')).resolves.toBe('failed');
    expect(getJob).not.toHaveBeenCalled();
  });
});
