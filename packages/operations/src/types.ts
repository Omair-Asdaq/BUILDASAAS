/** Phase 7 — Deployment & Operations (ROADMAP 7.1–7.11). Complete, deterministic generation. */

export interface OperationsInput {
  productId: string;
}

export interface StagingEnv {
  mirrorsProd: boolean;
  config: string[];
  smokeChecks: string[];
}

export interface SafeMigrationPlan {
  // A closed set of one: expand-contract is the only migration strategy this repository generates, and
  // naming it as a literal (not a free string) is what keeps a caller from inventing another.
  strategy: 'expand-contract';
  steps: string[];
  rollbackVerified: boolean;
}

export interface ReleaseStep {
  order: number;
  name: string;
  healthGate: string;
  /**
   * Whether this step is a health-check step. An explicit flag rather than matching the step's `name`:
   * a gate that decided "the rollout is health-checked" from a substring of a human-facing name would
   * flip the moment that name was reworded.
   */
  healthChecked: boolean;
}

/**
 * The release strategies, as a runtime list so a consumer can validate one without importing the whole
 * plan type. `ReleasePlan['strategy']` is derived from it, so the list and the type cannot drift.
 */
export const RELEASE_STRATEGIES = ['canary', 'blue-green', 'rolling', 'flagged'] as const;
export type ReleaseStrategy = (typeof RELEASE_STRATEGIES)[number];

export interface ReleasePlan {
  strategy: ReleaseStrategy;
  steps: ReleaseStep[];
  /** A documented rollback path is mandatory (ROADMAP 7.3). */
  rollback: string;
}

export interface HealthCheck {
  name: string;
  kind: 'readiness' | 'liveness' | 'synthetic';
  endpoint: string;
}

export interface MonitoringPlan {
  slis: string[];
  alerts: string[];
  dashboards: string[];
}

export interface AnalyticsPlan {
  dashboards: string[];
  events: string[];
}

export interface AnomalyRule {
  name: string;
  metric: string;
  threshold: number;
  correlatesWithChanges: boolean;
}

export interface AutoMitigation {
  action: 'scale' | 'restart' | 'rollback' | 'disable-feature';
  withinPolicy: boolean;
}

export interface IncidentRunbook {
  id: string;
  trigger: string;
  steps: string[];
}

export interface OperationsPlan {
  productId: string;
  staging: StagingEnv;
  migrations: SafeMigrationPlan;
  release: ReleasePlan;
  healthChecks: HealthCheck[];
  monitoring: MonitoringPlan;
  analytics: AnalyticsPlan;
  anomalyRules: AnomalyRule[];
  autoMitigations: AutoMitigation[];
  runbooks: IncidentRunbook[];
  /** Keep long-running workflows inside the Temporal event-history limit (improvements §5.1). */
  continueAsNewIterations: number;
}

export interface Phase7Gate {
  stagingMirrorsProd: boolean;
  rollbackProven: boolean;
  healthGreen: boolean;
  monitoringActive: boolean;
  anomalyCorrelatesChanges: boolean;
  autoMitigationWithinPolicy: boolean;
  continueAsNewOk: boolean;
}

export interface Phase7Result {
  plan: OperationsPlan;
  gate: Phase7Gate;
}
