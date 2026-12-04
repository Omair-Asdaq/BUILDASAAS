import { describe, expect, it } from 'vitest';
import { OperationsPipeline, deterministicOperations } from './index.js';

const input = { productId: 'concept-opp-1' };

describe('operations pipeline', () => {
  it('generates a complete operations plan whose gate passes', async () => {
    const { plan, gate } = await new OperationsPipeline().run(input);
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

  it('covers every ROADMAP 7.x area', async () => {
    const { plan } = await new OperationsPipeline().run(input);
    expect(plan.staging.smokeChecks.length).toBeGreaterThan(0);
    expect(plan.migrations.strategy).toBe('expand-contract');
    expect(plan.monitoring.slis.length).toBeGreaterThanOrEqual(4);
    expect(plan.analytics.dashboards.length).toBeGreaterThanOrEqual(5);
    expect(plan.anomalyRules.length).toBeGreaterThan(0);
    expect(plan.autoMitigations.length).toBeGreaterThanOrEqual(4);
    expect(plan.runbooks.length).toBeGreaterThanOrEqual(2);
  });

  it('orders release steps and gates each on health', async () => {
    const { plan } = await new OperationsPipeline().run(input);
    expect(plan.release.steps.map((step) => step.order)).toEqual([1, 2, 3, 4]);
    expect(plan.release.steps.every((step) => step.healthGate.length > 0)).toBe(true);
  });

  it('is reproducible', async () => {
    const first = await new OperationsPipeline().run(input);
    const second = await new OperationsPipeline().run(input);
    expect(first.plan).toEqual(second.plan);
  });

  it('fails the health gate when an analyst omits a synthetic check', async () => {
    // The gate must judge the checks it was handed. Before the seam the pipeline wrote all three
    // kinds and then looked for all three in the same array, so this could not fail.
    const base = deterministicOperations(input);
    const { gate, plan } = await new OperationsPipeline({
      analyst: () => ({
        ...base,
        healthChecks: base.healthChecks.filter((check) => check.kind !== 'synthetic'),
      }),
    }).run(input);
    expect(gate.healthGreen).toBe(false);
    expect(plan.healthChecks.some((check) => check.kind === 'synthetic')).toBe(false);
  });

  it('fails the rollback gate when an analyst reports an unverified migration rollback', async () => {
    const base = deterministicOperations(input);
    const { gate } = await new OperationsPipeline({
      analyst: () => ({ ...base, migrations: { ...base.migrations, rollbackVerified: false } }),
    }).run(input);
    expect(gate.rollbackProven).toBe(false);
  });

  it('fails the mitigation gate when an analyst proposes an action outside policy', async () => {
    const base = deterministicOperations(input);
    const { gate } = await new OperationsPipeline({
      analyst: () =>
        Promise.resolve({
          ...base,
          autoMitigations: [
            ...base.autoMitigations,
            { action: 'rollback' as const, withinPolicy: false },
          ],
        }),
    }).run(input);
    expect(gate.autoMitigationWithinPolicy).toBe(false);
  });

  it('fails the anomaly gate when an analyst reports a rule that ignores changes', async () => {
    const base = deterministicOperations(input);
    const { gate } = await new OperationsPipeline({
      analyst: () => ({
        ...base,
        anomalyRules: [
          { name: 'spike', metric: 'error_rate', threshold: 0.05, correlatesWithChanges: false },
        ],
      }),
    }).run(input);
    expect(gate.anomalyCorrelatesChanges).toBe(false);
  });
});
