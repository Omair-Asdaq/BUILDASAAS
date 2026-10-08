import { describe, expect, it } from 'vitest';
import { OperationsPipeline } from './index.js';

const input = { productId: 'concept-opp-1' };

describe('operations pipeline', () => {
  it('generates a complete operations plan whose gate passes', () => {
    const { plan, gate } = new OperationsPipeline().run(input);
    expect(gate).toEqual({
      stagingMirrorsProd: true,
      rollbackProven: true,
      healthGreen: true,
      monitoringActive: true,
      anomalyCorrelatesChanges: true,
      autoMitigationWithinPolicy: true,
      continueAsNewOk: true,
    });
    expect(plan.release.rollback.length).toBeGreaterThan(0);
    expect(plan.healthChecks.map((check) => check.kind)).toEqual(['readiness', 'liveness', 'synthetic']);
    expect(plan.continueAsNewIterations).toBeGreaterThanOrEqual(100);
  });

  it('covers every ROADMAP 7.x area', () => {
    const { plan } = new OperationsPipeline().run(input);
    expect(plan.staging.smokeChecks.length).toBeGreaterThan(0);
    expect(plan.migrations.strategy).toBe('expand-contract');
    expect(plan.monitoring.slis.length).toBeGreaterThanOrEqual(4);
    expect(plan.analytics.dashboards.length).toBeGreaterThanOrEqual(5);
    expect(plan.anomalyRules.length).toBeGreaterThan(0);
    expect(plan.autoMitigations.length).toBeGreaterThanOrEqual(4);
    expect(plan.runbooks.length).toBeGreaterThanOrEqual(2);
  });

  it('orders release steps and gates each on health', () => {
    const { plan } = new OperationsPipeline().run(input);
    expect(plan.release.steps.map((step) => step.order)).toEqual([1, 2, 3, 4]);
    expect(plan.release.steps.every((step) => step.healthGate.length > 0)).toBe(true);
  });

  it('is reproducible', () => {
    const first = new OperationsPipeline().run(input);
    const second = new OperationsPipeline().run(input);
    expect(first.plan).toEqual(second.plan);
  });
});
