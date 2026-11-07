import { describe, expect, it } from 'vitest';
import { APP_NAME, plannedStages } from './index.js';

describe('orchestrator', () => {
  it('names the app', () => {
    expect(APP_NAME).toBe('orchestrator');
  });

  it('plans the per-kind stage sequence', () => {
    expect(plannedStages('research')).toEqual([
      'scope',
      'discover',
      'collect',
      'normalize',
      'score',
    ]);
    expect(plannedStages('build').length).toBeGreaterThan(1);
  });
});
