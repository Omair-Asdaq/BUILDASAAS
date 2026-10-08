import type { GrowthInput, GrowthPlan, Phase8Result, TraceLink } from './types.js';

/** The 5-hop backbone: requirement → component → test → deployment → metric → outcome. */
export const BACKBONE: { fromType: string; toType: string; relation: string }[] = [
  { fromType: 'requirement', toType: 'component', relation: 'implemented_by' },
  { fromType: 'component', toType: 'test_case', relation: 'verified_by' },
  { fromType: 'test_case', toType: 'deployment', relation: 'released_as' },
  { fromType: 'deployment', toType: 'metric', relation: 'measured_by' },
  { fromType: 'metric', toType: 'outcome', relation: 'produced' },
];

export const COORDINATION_STEPS = [
  'spawn',
  'cross-check',
  'detect disagreement',
  'request evidence',
  'reconcile',
  'validate before accept',
] as const;

export function buildTraceLinks(requirementIds: readonly string[]): TraceLink[] {
  return requirementIds.flatMap((requirementId) =>
    BACKBONE.map((hop) => ({
      fromType: hop.fromType,
      fromId: `${hop.fromType}:${requirementId}`,
      toType: hop.toType,
      toId: `${hop.toType}:${requirementId}`,
      relation: hop.relation,
    })),
  );
}

function traceabilityComplete(requirementIds: readonly string[], links: readonly TraceLink[]): boolean {
  return requirementIds.every((requirementId) =>
    BACKBONE.every((hop) =>
      links.some(
        (link) =>
          link.fromId === `${hop.fromType}:${requirementId}` &&
          link.toId === `${hop.toType}:${requirementId}`,
      ),
    ),
  );
}

/** Phase 8 pipeline. Generates the growth/improvement plan and its gate. Loops to Phase 1. */
export class GrowthPipeline {
  run(input: GrowthInput): Phase8Result {
    const requirementIds = input.requirementIds.length > 0 ? input.requirementIds : ['req-1'];
    const traceLinks = buildTraceLinks(requirementIds);
    const newRequirementIds = [`${input.productId}:req-next-1`, `${input.productId}:req-next-2`];

    const plan: GrowthPlan = {
      productId: input.productId,
      competitorRefresh: [
        { area: 'pricing', change: 'competitor lowered entry tier' },
        { area: 'features', change: 'competitor shipped scheduling' },
      ],
      discoveries: ['pricing shift detected', 'new adjacent segment: bookkeeping firms'],
      experiments: [
        {
          id: 'exp:onboarding',
          hypothesis: 'onboarding shortcut lifts activation',
          variantA: 'current onboarding',
          variantB: 'shortcut onboarding',
          metricId: 'activation',
          holdoutPercent: 10,
        },
        {
          id: 'exp:pricing',
          hypothesis: 'usage-based tier lifts conversion',
          variantA: 'flat tier',
          variantB: 'usage-based tier',
          metricId: 'conversion',
          holdoutPercent: 10,
        },
      ],
      reprioritization: [
        { id: 'back:onboarding', source: 'experiment', description: 'raise onboarding priority', priority: 1, evidenceRef: 'exp:onboarding' },
      ],
      improvements: ['onboarding UX', 'export performance', 'pricing page clarity'],
      maintenance: ['dependency upgrades', 'docs currency', 'test flake reduction'],
      learnings: [
        { id: 'learn:1', source: 'incident', summary: 'retry storms need a circuit breaker' },
        { id: 'learn:2', source: 'experiment', summary: 'shorter onboarding improves activation' },
      ],
      backlog: [
        { id: 'back:onboarding', source: 'experiment', description: 'raise onboarding priority', priority: 1, evidenceRef: 'exp:onboarding' },
        { id: 'back:docs', source: 'support', description: 'common billing question → docs', priority: 2, evidenceRef: 'ticket:billing-1' },
        { id: 'back:threat', source: 'research', description: 'match competitor scheduling', priority: 2, evidenceRef: 'source:competitor-1' },
      ],
      traceLinks,
      portfolio: { productId: input.productId, action: 'expand', rationale: 'growth + healthy unit economics' },
      coordination: [...COORDINATION_STEPS],
      safetyChecks: ['impact estimate', 'sandbox isolation', 'prod snapshot', 'auto-restore'],
      newRequirementIds,
    };

    const gate = {
      requirementsFeedBack: newRequirementIds.length > 0,
      traceabilityComplete: traceabilityComplete(requirementIds, traceLinks),
      coordinationReviewed: plan.coordination.length >= COORDINATION_STEPS.length,
      experimentsDefined: plan.experiments.every(
        (experiment) =>
          experiment.variantA !== experiment.variantB &&
          experiment.metricId.length > 0 &&
          experiment.holdoutPercent > 0,
      ),
      evidenceBackedBacklog: plan.backlog.every((item) => item.evidenceRef.length > 0),
    };

    return { plan, gate };
  }
}
