import { describe, expect, it } from 'vitest';
import {
  ArchitecturePipeline,
  SCREEN_STATES,
  componentGraphValid,
  deterministicArchitecture,
  everyRequirementHasComponent,
  everyRequirementHasSecurityControl,
  everyRequirementObservable,
} from './index.js';
import type { ArchitectureArtifacts } from './index.js';

const input = { productId: 'concept-opp-1', requirementIds: ['req-1', 'req-2', 'nfr-1'] };

describe('architecture pipeline', () => {
  it('generates a complete architecture whose gate passes', async () => {
    const { spec, gate } = await new ArchitecturePipeline().run(input);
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

  it('covers every ROADMAP 4.x area', async () => {
    const { spec } = await new ArchitecturePipeline().run(input);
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

  it('gives every screen all four states', async () => {
    const { spec } = await new ArchitecturePipeline().run(input);
    for (const screen of spec.ui.screens) {
      expect(screen.states).toEqual([...SCREEN_STATES]);
    }
  });

  it('keeps the component graph internally consistent', async () => {
    const { spec } = await new ArchitecturePipeline().run(input);
    expect(componentGraphValid(spec.components)).toBe(true);
  });

  it('flags an unmapped requirement', () => {
    const components = [{ id: 'c1', name: 'API', responsibility: 'x', requirementIds: ['req-1'], dependsOn: [] }];
    expect(everyRequirementHasComponent(['req-1', 'req-2'], components)).toBe(false);
    expect(everyRequirementHasComponent(['req-1'], components)).toBe(true);
  });

  it('justifies every tech choice with an ADR or rationale', async () => {
    const { spec, gate } = await new ArchitecturePipeline().run(input);
    // The gate reads the same property as the type: an ADR *and* a rationale per choice.
    expect(gate.everyTechChoiceJustified).toBe(true);
    expect(spec.tech.every((choice) => choice.adr !== null && choice.rationale.length > 0)).toBe(true);
  });

  it('binds every requirement to the observability signals that watch it', async () => {
    const { spec, gate } = await new ArchitecturePipeline().run(input);

    // Coverage is the union of the signals' own bindings, not a copy of the requirement list.
    expect(new Set(spec.observability.requirementCoverage)).toEqual(new Set(input.requirementIds));
    expect(spec.observability.slos.every((slo) => slo.requirementIds.length > 0)).toBe(true);
    expect(gate.everyRequirementObservable).toBe(true);

    // A requirement no signal watches fails the check — an unrecognised kind binds to nothing.
    expect(everyRequirementObservable(['custom-1'], spec.observability)).toBe(false);
    expect(
      everyRequirementObservable(input.requirementIds, {
        ...spec.observability,
        requirementCoverage: ['req-1'],
      }),
    ).toBe(false);
  });

  it('emits a secure-by-default baseline covering every requirement', async () => {
    const { spec, gate } = await new ArchitecturePipeline().run(input);
    expect(spec.securityBaseline.length).toBeGreaterThanOrEqual(8);
    expect(gate.everyRequirementHasSecurityControl).toBe(true);
    expect(
      everyRequirementHasSecurityControl(['req-1', 'req-2'], [
        { id: 'sec:x', description: 'x', appliesTo: ['req-1'] },
      ]),
    ).toBe(false);
  });

  it('is reproducible', async () => {
    const first = await new ArchitecturePipeline().run(input);
    const second = await new ArchitecturePipeline().run(input);
    expect(first.spec).toEqual(second.spec);
  });

  it('fails the gate when an analyst returns artifacts that do not satisfy it', async () => {
    // Before the seam existed this case could not exist: the pipeline generated the components and
    // then checked those same components, so `everyRequirementHasComponent` was true by construction.
    // An analyst that simply forgets `req-2` must now be *caught*, not quietly passed.
    const sloppy: ArchitectureArtifacts = deterministicArchitecture(input);
    const biased = {
      ...sloppy,
      components: sloppy.components.map((component) => ({
        ...component,
        requirementIds: component.requirementIds.filter((id) => id !== 'req-2'),
      })),
    };
    const { gate, spec } = await new ArchitecturePipeline({ analyst: () => biased }).run(input);

    expect(gate.everyRequirementHasComponent).toBe(false);
    // The artifact the gate judged is the artifact that was returned — not a freshly generated one.
    expect(
      spec.components.some((component) => component.requirementIds.includes('req-2')),
    ).toBe(false);
  });

  it('fails the gate when an analyst leaves a requirement unobservable', async () => {
    const base = deterministicArchitecture(input);
    const { gate } = await new ArchitecturePipeline({
      analyst: () => ({
        ...base,
        observability: { ...base.observability, requirementCoverage: ['req-1'] },
      }),
    }).run(input);
    expect(gate.everyRequirementObservable).toBe(false);
  });

  it('awaits an asynchronous analyst and judges its output', async () => {
    const base = deterministicArchitecture(input);
    const { gate } = await new ArchitecturePipeline({
      analyst: () =>
        Promise.resolve({ ...base, apis: base.apis.map((api) => ({ ...api, authz: '' })) }),
    }).run(input);
    expect(gate.everyEndpointHasAuthz).toBe(false);
  });
});
