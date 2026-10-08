export interface Persona {
  id: string;
  role: string;
  goals: string[];
  constraints: string[];
  triggers: string[];
}

export interface Job {
  id: string;
  personaId: string;
  when: string;
  iWant: string;
  soICan: string;
  successMetric: string;
}

export interface JourneyStep {
  name: string;
  emotion: 'positive' | 'neutral' | 'negative';
  friction: string;
}

export interface Journey {
  id: string;
  personaId: string;
  name: string;
  steps: JourneyStep[];
}

export interface RolePermission {
  role: string;
  permissions: string[];
}

export interface WorkflowDef {
  id: string;
  name: string;
  roles: RolePermission[];
}

export interface Rule {
  id: string;
  statement: string;
}

export interface EdgeCase {
  id: string;
  scenario: string;
  expected: string;
}

export type RequirementKind = 'functional' | 'nonfunctional';
export type Priority = 'must' | 'should' | 'could';

export interface Requirement {
  id: string;
  kind: RequirementKind;
  statement: string;
  priority: Priority;
  /** Testable acceptance criteria; empty means the requirement is not testable. */
  acceptanceCriteria: string[];
}

export interface SuccessMetric {
  id: string;
  name: string;
  target: number;
  source: string;
}

export interface AnalyticsEvent {
  id: string;
  name: string;
  metricIds: string[];
}

export interface PricingTier {
  id: string;
  name: string;
  priceUsdMonthly: number;
  features: string[];
}

export interface PricingPlan {
  tiers: PricingTier[];
}

export interface RequirementConflict {
  requirementIds: string[];
  reason: string;
}

export interface ProductSpec {
  productId: string;
  title: string;
  personas: Persona[];
  jobs: Job[];
  journeys: Journey[];
  workflows: WorkflowDef[];
  rules: Rule[];
  edgeCases: EdgeCase[];
  requirements: Requirement[];
  metrics: SuccessMetric[];
  analyticsEvents: AnalyticsEvent[];
  pricing: PricingPlan;
  onboarding: string[];
  retentionLoops: string[];
  supportProcesses: string[];
  growthLoops: string[];
}

export interface Phase3Gate {
  requirementsTestable: boolean;
  noUnresolvedConflicts: boolean;
  metricsHaveEvents: boolean;
  billingComplete: boolean;
  everyRequirementHasComponent?: boolean;
}

export interface Phase3Result {
  spec: ProductSpec;
  conflicts: RequirementConflict[];
  gate: Phase3Gate;
}
