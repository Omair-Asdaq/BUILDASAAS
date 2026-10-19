import { describe, expect, it } from 'vitest';

import { STAGE_SEQUENCES, plannedStages } from './index.js';

describe('stage sequences', () => {
  it('returns the per-kind sequence, not the kind itself', () => {
    expect(plannedStages('research')).toEqual([...STAGE_SEQUENCES.research]);
    expect(plannedStages('research').length).toBeGreaterThan(1);
    expect(plannedStages('build')).not.toEqual(['build']);
  });

  it('returns a copy, so a caller cannot mutate the table', () => {
    const stages = plannedStages('build');
    stages.push('tampered');
    expect(plannedStages('build')).not.toContain('tampered');
  });

  it('plans a product run as research, an approved scope, then the agent path on that scope', () => {
    // Mirrors `productStages` in @buildasaas/contracts, which is what the console submits.
    expect(plannedStages('product')).toEqual([
      ...STAGE_SEQUENCES.research,
      'specify',
      'plan',
      'code',
      'test',
      'review',
    ]);
  });

  it('fails loudly for an unconfigured kind instead of running a no-op', () => {
    // A kind outside the union is a programming error; it must throw, not return an empty plan.
    expect(() => plannedStages('nope' as never)).toThrow(/no stage sequence/);
  });
});
