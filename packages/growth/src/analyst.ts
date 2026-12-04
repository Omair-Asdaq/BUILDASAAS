import type {
  BacklogItem,
  CompetitorDiff,
  Experiment,
  GrowthInput,
  LearningRecord,
  Phase8Gate,
  PortfolioDecision,
  TraceLink,
} from './types.js';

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

export function traceabilityComplete(
  requirementIds: readonly string[],
  links: readonly TraceLink[],
): boolean {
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

/**
 * The part of the Phase-8 plan the gate is computed over. What an analyst is asked to supply; the
 * gate measures what came back. The scaffolding the gate does not read (discoveries, improvements,
 * maintenance lists) stays generated.
 */
export interface GrowthArtifacts {
  competitorRefresh: CompetitorDiff[];
  experiments: Experiment[];
  reprioritization: BacklogItem[];
  backlog: BacklogItem[];
  learnings: LearningRecord[];
  portfolio: PortfolioDecision;
  coordination: string[];
  newRequirementIds: string[];
  traceLinks: TraceLink[];
}

/**
 * Something that produces Phase-8 artifacts for a product. Injected, never imported by the pipeline:
 * the pipeline holds the gate, the analyst holds the judgement.
 */
export type GrowthAnalyst = (
  input: GrowthInput,
) => GrowthArtifacts | Promise<GrowthArtifacts>;

/** The Phase-8 gate, computed over whatever artifacts it is handed. */
export function growthGate(
  requirementIds: readonly string[],
  artifacts: GrowthArtifacts,
): Phase8Gate {
  return {
    requirementsFeedBack: artifacts.newRequirementIds.length > 0,
    traceabilityComplete: traceabilityComplete(requirementIds, artifacts.traceLinks),
    coordinationReviewed: artifacts.coordination.length >= COORDINATION_STEPS.length,
    experimentsDefined: artifacts.experiments.every(
      (experiment) =>
        experiment.variantA !== experiment.variantB &&
        experiment.metricId.length > 0 &&
        experiment.holdoutPercent > 0,
    ),
    evidenceBackedBacklog: artifacts.backlog.every((item) => item.evidenceRef.length > 0),
  };
}

/**
 * The baseline used when no analyst is supplied: byte-for-byte the plan this package generated
 * before the seam existed, so injecting nothing changes nothing.
 */
export function deterministicGrowth(input: GrowthInput): GrowthArtifacts {
  const requirementIds = input.requirementIds.length > 0 ? input.requirementIds : ['req-1'];
  const backlog: BacklogItem[] = [
    { id: 'back:onboarding', source: 'experiment', description: 'raise onboarding priority', priority: 1, evidenceRef: 'exp:onboarding' },
    { id: 'back:docs', source: 'support', description: 'common billing question → docs', priority: 2, evidenceRef: 'ticket:billing-1' },
    { id: 'back:threat', source: 'research', description: 'match competitor scheduling', priority: 2, evidenceRef: 'source:competitor-1' },
  ];
  return {
    competitorRefresh: [
      { area: 'pricing', change: 'competitor lowered entry tier' },
      { area: 'features', change: 'competitor shipped scheduling' },
    ],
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
    reprioritization: [backlog[0]!],
    backlog,
    learnings: [
      { id: 'learn:1', source: 'incident', summary: 'retry storms need a circuit breaker' },
      { id: 'learn:2', source: 'experiment', summary: 'shorter onboarding improves activation' },
    ],
    portfolio: {
      productId: input.productId,
      action: 'expand',
      rationale: 'growth + healthy unit economics',
    },
    coordination: [...COORDINATION_STEPS],
    newRequirementIds: [`${input.productId}:req-next-1`, `${input.productId}:req-next-2`],
    traceLinks: buildTraceLinks(requirementIds),
  };
}

export { COORDINATION_STEPS as COORDINATION };
