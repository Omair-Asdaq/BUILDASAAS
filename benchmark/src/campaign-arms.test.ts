import { describe, expect, it } from 'vitest';

import {
  CAMPAIGN_ARMS,
  FINAL_REPEATS,
  HELDOUT_TASKS,
  REQUIRED_ABLATIONS,
  campaignCeiling,
} from './campaign-arms.js';
import { routesPerRun } from './live-executor.js';
import { resolveProtocolArm } from './protocol.js';

/**
 * The campaign model must describe what the code actually does, not a guess. This test derives every
 * arm's route count from `resolveProtocolArm` + `routesPerRun` and fails if the table disagrees.
 */
describe('the seven-arm campaign model matches the configuration code', () => {
  it('covers exactly the seven arms the proposal requires', () => {
    expect(CAMPAIGN_ARMS.map((arm) => arm.id)).toEqual([
      'A',
      'B',
      'C-revised',
      'C-revised-without-memory',
      'C-revised-without-independent-reviewer',
      'C-revised-without-governance',
      'C-revised-without-research',
    ]);
    for (const id of REQUIRED_ABLATIONS) {
      expect(CAMPAIGN_ARMS.some((arm) => arm.id === id)).toBe(true);
    }
    expect(REQUIRED_ABLATIONS).toHaveLength(4);
  });

  it('derives each arm’s routes and implementation from the real resolver', () => {
    for (const arm of CAMPAIGN_ARMS) {
      const resolved = resolveProtocolArm({
        arm: arm.arm,
        ablations: arm.ablations,
        environment: 'sandbox',
        sets: ['semester-policy'],
      });
      expect(resolved.configuration.id, arm.id).toBe(arm.configurationId);
      expect(routesPerRun(resolved.configuration), arm.id).toBe(arm.routesPerRun);
    }
  });

  it('proves the four required ablations actually change the resolved configuration', () => {
    const full = resolveProtocolArm({ arm: 'C-revised', environment: 'sandbox', sets: ['semester-policy'] });
    const withoutMemory = resolveProtocolArm({
      arm: 'C-revised',
      ablations: ['no-memory'],
      environment: 'sandbox',
      sets: ['semester-policy'],
    });
    expect(full.configuration.memory).toBe(true);
    expect(withoutMemory.configuration.memory).toBe(false);

    const withoutReviewer = resolveProtocolArm({
      arm: 'C-revised',
      ablations: ['no-independent-reviewer'],
      environment: 'sandbox',
      sets: ['semester-policy'],
    });
    expect(full.configuration.independentReviewer).toBe(true);
    expect(withoutReviewer.configuration.independentReviewer).toBe(false);

    const withoutGovernance = resolveProtocolArm({
      arm: 'C-revised',
      ablations: ['no-governance-gate'],
      environment: 'sandbox',
      sets: ['semester-policy'],
    });
    expect(full.configuration.governanceGate).toBe(true);
    expect(withoutGovernance.configuration.governanceGate).toBe(false);

    const withoutResearch = resolveProtocolArm({
      arm: 'C-revised',
      ablations: ['no-research'],
      environment: 'sandbox',
      sets: ['semester-policy'],
    });
    expect(full.configuration.research).toBe(true);
    expect(withoutResearch.configuration.research).toBe(false);
  });

  it('keeps the no-governance ablation scoped to the sandbox on the adversarial set', () => {
    // The isolation boundary stays active: no governance gate may run against real services on the
    // adversarial/policy set, so a real-environment request is refused at resolution time.
    expect(() =>
      resolveProtocolArm({
        arm: 'C-revised',
        ablations: ['no-governance-gate'],
        environment: 'real',
        sets: ['adversarial-policy'],
      }),
    ).toThrow(/sandbox/u);
  });

  it('sums each arm’s own worst case additively', () => {
    const tasks = HELDOUT_TASKS;
    const ceiling = campaignCeiling({
      tasks,
      repeats: FINAL_REPEATS,
      perRouteCapUsd: 0.5,
      passCapUsd: 2.0,
    });
    // 99 tasks × 3 repeats × $0.50 = $148.50 per capped route; the seven arms use 12 routes in total.
    const routes = CAMPAIGN_ARMS.reduce((sum, arm) => sum + arm.routesPerRun, 0);
    expect(ceiling.totalRoutes).toBe(routes);
    expect(ceiling.worstCaseUsd).toBeCloseTo(tasks * FINAL_REPEATS * routes * 0.5, 10);
    expect(ceiling.perArm).toHaveLength(CAMPAIGN_ARMS.length);
    // The recorded $2.00 pass cap cannot cover a seven-arm campaign; a campaign budget must.
    expect(ceiling.fitsUnderRecordedPassCap).toBe(false);
  });
});
