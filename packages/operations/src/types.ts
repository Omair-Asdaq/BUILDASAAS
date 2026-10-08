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
  strategy: 'expand-contract';
  steps: string[];
  rollbackVerified: boolean;
}

export interface ReleaseStep {
  order: number;
  name: string;
  healthGate: string;
}

export interface ReleasePlan {
  strategy: 'canary' | 'blue-green' | 'rolling' | 'flagged';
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
