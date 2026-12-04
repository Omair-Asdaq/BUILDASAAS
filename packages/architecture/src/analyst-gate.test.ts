import { describe, expect, it } from 'vitest';
import { ArchitecturePipeline } from './index.js';
import type { ArchitectureArtifacts } from './index.js';

const input = { productId: 'concept-opp-1', requirementIds: ['req-1', 'req-2', 'nfr-1'] };

/**
 * The test that must FAIL before the analyst seam exists, and pass after.
 *
 * It hands the pipeline a good set of artifacts and then removes `req-2` from every component — a
 * gate that judges what it was given must answer `false`. Before the seam the pipeline ignored the
 * injected analyst entirely, regenerated its own components (which cover every requirement by
 * construction), and answered `true`, so this assertion was unreachable.
 *
 * The artifacts are written out here rather than imported so the failure is about the gate, not about
 * a missing helper.
 */
describe('architecture gate over analysed artifacts', () => {
  const analysed: ArchitectureArtifacts = {
    components: [
      {
        id: 'comp:api',
        name: 'API',
        responsibility: 'requests',
        // `req-2` deliberately missing.
        requirementIds: ['req-1', 'nfr-1'],
        dependsOn: [],
      },
    ],
    apis: [
      {
        id: 'api:x',
        componentId: 'comp:api',
        method: 'GET',
        path: '/x',
        authz: 'role:viewer',
        requestSchema: '{}',
        responseSchema: '{}',
        errors: [],
      },
    ],
    observability: {
      slis: [{ name: 'availability', requirementIds: ['req-1', 'req-2', 'nfr-1'] }],
      slos: [{ name: 'availability', target: 0.999, requirementIds: ['req-1', 'req-2', 'nfr-1'] }],
      dashboards: ['health'],
      alerts: [{ name: 'error-rate', requirementIds: ['req-1', 'req-2', 'nfr-1'] }],
      requirementCoverage: ['req-1', 'req-2', 'nfr-1'],
    },
    screens: [{ name: 'dashboard', states: ['loading', 'empty', 'error', 'success'] }],
    infra: {
      environments: ['staging', 'prod'],
      ciPipeline: ['test'],
      secretRefs: ['secret:x'],
      rpoMinutes: 15,
      rtoMinutes: 60,
      autoscaling: 'cpu > 70%',
      backup: 'nightly',
    },
    tech: [{ area: 'runtime', choice: 'node', rationale: 'x', adr: 'ADR 0001' }],
    securityBaseline: [
      { id: 'sec:x', description: 'x', appliesTo: ['req-1', 'req-2', 'nfr-1'] },
    ],
  };

  it('fails the gate when the analyst leaves a requirement unmapped', async () => {
    const { gate } = await new ArchitecturePipeline({ analyst: () => analysed }).run(input);
    expect(gate.everyRequirementHasComponent).toBe(false);
  });

  it('passes the same gate once every requirement is mapped', async () => {
    const { gate } = await new ArchitecturePipeline({
      analyst: () => ({
        ...analysed,
        components: [
          { ...analysed.components[0]!, requirementIds: ['req-1', 'req-2', 'nfr-1'] },
        ],
      }),
    }).run(input);
    expect(gate.everyRequirementHasComponent).toBe(true);
  });
});
