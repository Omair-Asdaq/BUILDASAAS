import { describe, expect, it } from 'vitest';
import {
  ArchitecturePipeline,
  SCREEN_STATES,
  componentGraphValid,
  everyRequirementHasComponent,
  everyRequirementHasSecurityControl,
} from './index.js';

const input = { productId: 'concept-opp-1', requirementIds: ['req-1', 'req-2', 'nfr-1'] };

describe('architecture pipeline', () => {
  it('generates a complete architecture whose gate passes', () => {
    const { spec, gate } = new ArchitecturePipeline().run(input);
    expect(gate).toEqual({
      everyRequirementHasComponent: true,
      everyEndpointHasAuthz: true,
      everyRequirementObservable: true,
      everyScreenHasAllStates: true,
      drAndScalingSpecified: true,
      everyTechChoiceJustified: true,
      everyRequirementHasSecurityControl: true,
    });
    expect(spec.components.length).toBe(4);
    expect(spec.apis.length).toBeGreaterThanOrEqual(3);
    expect(spec.tables[0]?.columns.length).toBeGreaterThan(0);
    expect(spec.migrations).toHaveLength(2);
    expect(spec.infra.environments).toEqual(['staging', 'prod']);
    expect(spec.docs).toContain('runbooks');
    expect(spec.devTooling).toContain('vitest');
  });

  it('covers every ROADMAP 4.x area', () => {
    const { spec } = new ArchitecturePipeline().run(input);
    expect(spec.frontend.bundleBudgetKb).toBeGreaterThan(0);
    expect(spec.auth.roles.length).toBeGreaterThan(0);
    expect(spec.queues[0]?.idempotencyKey).toBeTruthy();
    expect(spec.caches[0]?.ttlSeconds).toBeGreaterThan(0);
    expect(spec.storage.length).toBeGreaterThan(0);
    expect(spec.search.length).toBeGreaterThan(0);
    expect(spec.observability.slos.length).toBeGreaterThanOrEqual(3);
    expect(spec.workers.length).toBeGreaterThan(0);
    expect(spec.notifications.length).toBeGreaterThan(0);
    expect(spec.ui.accessibility).toMatch(/WCAG/);
  });

  it('gives every screen all four states', () => {
    const { spec } = new ArchitecturePipeline().run(input);
    for (const screen of spec.ui.screens) {
      expect(screen.states).toEqual([...SCREEN_STATES]);
    }
  });

  it('keeps the component graph internally consistent', () => {
    const { spec } = new ArchitecturePipeline().run(input);
    expect(componentGraphValid(spec.components)).toBe(true);
  });

  it('flags an unmapped requirement', () => {
    const components = [{ id: 'c1', name: 'API', responsibility: 'x', requirementIds: ['req-1'], dependsOn: [] }];
    expect(everyRequirementHasComponent(['req-1', 'req-2'], components)).toBe(false);
    expect(everyRequirementHasComponent(['req-1'], components)).toBe(true);
  });

  it('justifies every tech choice with an ADR or rationale', () => {
    const { spec } = new ArchitecturePipeline().run(input);
    expect(spec.tech.every((choice) => choice.adr !== null && choice.rationale.length > 0)).toBe(true);
  });

  it('emits a secure-by-default baseline covering every requirement', () => {
    const { spec, gate } = new ArchitecturePipeline().run(input);
    expect(spec.securityBaseline.length).toBeGreaterThanOrEqual(8);
    expect(gate.everyRequirementHasSecurityControl).toBe(true);
    expect(
      everyRequirementHasSecurityControl(['req-1', 'req-2'], [
        { id: 'sec:x', description: 'x', appliesTo: ['req-1'] },
      ]),
    ).toBe(false);
  });

  it('is reproducible', () => {
    const first = new ArchitecturePipeline().run(input);
    const second = new ArchitecturePipeline().run(input);
    expect(first.spec).toEqual(second.spec);
  });
});
