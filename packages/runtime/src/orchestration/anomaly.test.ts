import { describe, expect, it } from 'vitest';

import { ProgressMonitor } from './anomaly.js';
import type { AttemptObservation } from './anomaly.js';

const attempt = (n: number, change: Partial<AttemptObservation> = {}): AttemptObservation => ({
  attempt: n,
  candidateHash: `c${String(n)}`,
  failing: ['build'],
  failureDigest: `d${String(n)}`,
  passedChecks: 1,
  costUsd: 0.01,
  ...change,
});

describe('the progress monitor', () => {
  it('sees nothing wrong in attempts that change and gain', () => {
    const monitor = new ProgressMonitor();
    expect(monitor.observe(attempt(1))).toBeNull();
    expect(monitor.observe(attempt(2, { passedChecks: 2 }))).toBeNull();
    expect(monitor.observe(attempt(3, { failing: [], passedChecks: 3 }))).toBeNull();
    expect(monitor.observed()).toHaveLength(3);
  });

  it('names a candidate written twice in a row', () => {
    const monitor = new ProgressMonitor();
    monitor.observe(attempt(1));
    expect(monitor.observe(attempt(2, { candidateHash: 'c1' }))).toMatchObject({
      kind: 'repeated-candidate',
      attempt: 2,
    });
  });

  it('names a return to an earlier candidate', () => {
    const monitor = new ProgressMonitor();
    monitor.observe(attempt(1));
    monitor.observe(attempt(2));
    expect(monitor.observe(attempt(3, { candidateHash: 'c1' }))).toMatchObject({
      kind: 'oscillation',
      attempt: 3,
    });
  });

  it('names checks that fail the same way twice, and not ones whose output moved', () => {
    const stuck = new ProgressMonitor();
    stuck.observe(attempt(1, { failureDigest: 'same' }));
    expect(stuck.observe(attempt(2, { failureDigest: 'same' }))).toMatchObject({
      kind: 'stalled-checks',
      attempt: 2,
    });

    const moving = new ProgressMonitor();
    moving.observe(attempt(1));
    expect(moving.observe(attempt(2))).toBeNull();
  });

  it('never takes two attempts that wrote nothing for a repeated candidate', () => {
    const monitor = new ProgressMonitor();
    monitor.observe(attempt(1, { candidateHash: '' }));
    expect(monitor.observe(attempt(2, { candidateHash: '' }))).toBeNull();
  });

  it('names spend that rises with no check gained, and only when every cost is known', () => {
    const monitor = new ProgressMonitor();
    monitor.observe(attempt(1, { costUsd: 0.01 }));
    monitor.observe(attempt(2, { costUsd: 0.01 }));
    expect(monitor.observe(attempt(3, { costUsd: 0.02 }))).toMatchObject({
      kind: 'spend-without-progress',
      attempt: 3,
    });

    const unknown = new ProgressMonitor();
    unknown.observe(attempt(1, { costUsd: null }));
    unknown.observe(attempt(2));
    expect(unknown.observe(attempt(3, { costUsd: 0.05 }))).toBeNull();
  });
});
