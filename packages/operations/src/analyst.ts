import type {
  AnomalyRule,
  AutoMitigation,
  HealthCheck,
  IncidentRunbook,
  MonitoringPlan,
  OperationsInput,
  OperationsPlan,
  Phase7Gate,
  SafeMigrationPlan,
  StagingEnv,
} from './types.js';

/**
 * The part of the Phase-7 plan the gate is computed over. What an analyst is asked to supply; the
 * gate measures what came back. The scaffolding the gate does not read (analytics, runbook text)
 * stays generated.
 */
export interface OperationsArtifacts {
  staging: StagingEnv;
  migrations: SafeMigrationPlan;
  release: OperationsPlan['release'];
  healthChecks: HealthCheck[];
  monitoring: MonitoringPlan;
  anomalyRules: AnomalyRule[];
  autoMitigations: AutoMitigation[];
}

/**
 * Something that produces Phase-7 artifacts for a product. Injected, never imported by the pipeline:
 * the pipeline holds the gate, the analyst holds the judgement.
 */
export type OperationsAnalyst = (
  input: OperationsInput,
) => OperationsArtifacts | Promise<OperationsArtifacts>;

/** The Phase-7 gate, computed over whatever plan it is handed. */
export function operationsGate(plan: OperationsPlan): Phase7Gate {
  const kinds = new Set(plan.healthChecks.map((check) => check.kind));
  return {
    stagingMirrorsProd: plan.staging.mirrorsProd && plan.staging.smokeChecks.length > 0,
    rollbackProven:
      plan.release.rollback.length > 0 &&
      plan.release.steps.some((step) => step.healthChecked) &&
      plan.migrations.rollbackVerified,
    healthGreen: kinds.has('readiness') && kinds.has('liveness') && kinds.has('synthetic'),
    monitoringActive: plan.monitoring.alerts.length >= 3 && plan.monitoring.dashboards.length > 0,
    anomalyCorrelatesChanges: plan.anomalyRules.every((rule) => rule.correlatesWithChanges),
    autoMitigationWithinPolicy: plan.autoMitigations.every((mitigation) => mitigation.withinPolicy),
    continueAsNewOk: plan.continueAsNewIterations >= 100 && plan.continueAsNewIterations <= 1000,
  };
}

const DEFAULT_CONTINUE_AS_NEW = 500;

function runbooks(): IncidentRunbook[] {
  return [
    {
      id: 'rb:incident',
      trigger: 'error-rate alert',
      steps: ['correlate with recent changes', 'mitigate within policy', 'open incident', 'update runbook'],
    },
    {
      id: 'rb:rollback',
      trigger: 'canary health failure',
      steps: ['halt rollout', 'rollback to previous revision', 'verify health', 'notify'],
    },
  ];
}

/**
 * The baseline used when no analyst is supplied: byte-for-byte the plan this package generated
 * before the seam existed, so injecting nothing changes nothing.
 */
export function deterministicOperations(_input: OperationsInput): OperationsArtifacts {
  return {
    staging: {
      mirrorsProd: true,
      config: ['same env vars', 'same migrations', 'same secrets shape'],
      smokeChecks: ['GET /healthz', 'login flow', 'create export'],
    },
    migrations: {
      strategy: 'expand-contract',
      steps: ['add nullable column', 'backfill', 'switch reads', 'drop old column'],
      rollbackVerified: true,
    },
    release: {
      strategy: 'canary',
      steps: [
        { order: 1, name: 'deploy canary', healthGate: 'canary error-rate < 1%', healthChecked: false },
        { order: 2, name: 'canary health check', healthGate: 'canary p95 < 500ms', healthChecked: true },
        { order: 3, name: 'progressive rollout', healthGate: 'error-rate stable', healthChecked: false },
        { order: 4, name: 'post-deploy health', healthGate: 'all health checks green', healthChecked: true },
      ],
      rollback: 'kubectl rollout undo to previous revision',
    },
    healthChecks: [
      { name: 'readiness', kind: 'readiness', endpoint: '/readyz' },
      { name: 'liveness', kind: 'liveness', endpoint: '/healthz' },
      { name: 'synthetic login', kind: 'synthetic', endpoint: '/synthetic/login' },
    ],
    monitoring: {
      slis: ['uptime', 'latency', 'throughput', 'error rate', 'resource use'],
      alerts: ['error-rate', 'latency', 'dependency-failure', 'security-event', 'resource-saturation'],
      dashboards: ['service health', 'infra'],
    },
    anomalyRules: [
      { name: 'error spike', metric: 'error_rate', threshold: 0.05, correlatesWithChanges: true },
      { name: 'latency regression', metric: 'p95_latency_ms', threshold: 500, correlatesWithChanges: true },
    ],
    autoMitigations: [
      { action: 'scale', withinPolicy: true },
      { action: 'restart', withinPolicy: true },
      { action: 'rollback', withinPolicy: true },
      { action: 'disable-feature', withinPolicy: true },
    ],
  };
}

export { runbooks, DEFAULT_CONTINUE_AS_NEW };
