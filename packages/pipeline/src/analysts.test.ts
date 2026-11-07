import { AXES } from '@buildasaas/concepts';
import { describe, expect, it } from 'vitest';
import type { Concept } from '@buildasaas/concepts';
import type { Problem } from '@buildasaas/research';

import { modelConceptAnalyst, modelSignalAxisDeriver } from './analysts.js';
import type { AnalystModel } from './analysts.js';

const problem: Problem = {
  id: 'p1',
  summary: 'finance teams reconcile invoices by hand',
  frequency: 4,
  severity: 0.8,
  embedding: [],
  evidenceRefs: ['doc-1'],
};

const concept: Concept = {
  id: 'c1',
  opportunityId: 'o1',
  title: 'invoice reconciliation',
  valueProp: 'automate the monthly close',
  whyNow: 'finance teams are overloaded',
  user: 'finance manager',
  problemIds: ['p1'],
  tamUsd: 2_000_000,
  status: 'candidate',
};

function model(reply: unknown): AnalystModel {
  return {
    complete: () => Promise.resolve({ text: JSON.stringify(reply) }),
  };
}

describe('model-backed phase analysts', () => {
  it('returns validated signal axes', async () => {
    const axes = await modelSignalAxisDeriver(
      model({ demand: 0.9, trendVelocity: 0.8, willingnessToPay: 0.7, incumbencyWeakness: 0.6 }),
    )(problem, 10);
    expect(axes).toEqual({
      demand: 0.9,
      trendVelocity: 0.8,
      willingnessToPay: 0.7,
      incumbencyWeakness: 0.6,
    });
  });

  it('falls back deterministically on a malformed or out-of-range reply', async () => {
    const missing = await modelSignalAxisDeriver(model({ demand: 0.9 }))(problem, 10);
    expect(missing).toMatchObject({ demand: 0.4, trendVelocity: 0.4 });
    const outOfRange = await modelSignalAxisDeriver(
      model({ demand: 1.2, trendVelocity: 0.2, willingnessToPay: 0.2, incumbencyWeakness: 0.2 }),
    )(problem, 10);
    expect(outOfRange).toMatchObject({ demand: 0.4, trendVelocity: 0.4 });
  });

  it('returns all 13 concept axes and falls back on an incomplete reply', async () => {
    const axes = await modelConceptAnalyst(
      model(Object.fromEntries(AXES.map((axis) => [axis, 0.75]))),
    )(concept);
    expect(Object.keys(axes)).toHaveLength(13);
    expect(axes.market_size).toBe(0.75);

    const fallback = await modelConceptAnalyst(model({ market_size: 0.9 }))(concept);
    expect(Object.keys(fallback)).toHaveLength(13);
    expect(fallback.market_size).toBeCloseTo(0.002, 6);
  });
});
