import { SCREEN_STATES } from './types.js';
import type {
  ApiContract,
  ArchitectureInput,
  ArchitectureSpec,
  Component,
  ComponentEdge,
  DataTable,
  ObservabilityDesign,
  Phase4Result,
  SecurityControl,
  TechChoice,
  UiScreen,
} from './types.js';
import { deterministicArchitecture } from './analyst.js';
import type { ArchitectureAnalyst, ArchitectureArtifacts } from './analyst.js';

export function everyRequirementHasComponent(
  requirementIds: readonly string[],
  components: readonly Component[],
): boolean {
  return requirementIds.every((id) =>
    components.some((component) => component.requirementIds.includes(id)),
  );
}

/**
 * A requirement is observable only when a signal actually watches it: the check reads the signals'
 * own bindings (via `requirementCoverage`), so a requirement nothing observes — or one whose kind
 * could not be inferred — is reported uncovered instead of being assumed observable.
 */
export function everyRequirementObservable(
  requirementIds: readonly string[],
  observability: Pick<ObservabilityDesign, 'requirementCoverage'>,
): boolean {
  const covered = new Set(observability.requirementCoverage);
  return requirementIds.every((id) => covered.has(id));
}

export function componentGraphValid(components: readonly Component[]): boolean {
  const ids = new Set(components.map((component) => component.id));
  return components.every((component) => component.dependsOn.every((dep) => ids.has(dep)));
}

/** Every requirement must be covered by at least one security control before a product ships. */
export function everyRequirementHasSecurityControl(
  requirementIds: readonly string[],
  controls: readonly SecurityControl[],
): boolean {
  return requirementIds.every((id) => controls.some((control) => control.appliesTo.includes(id)));
}

/** The Phase-4 gate, computed over whatever artifacts it is handed. */
export function architectureGate(
  requirementIds: readonly string[],
  artifacts: ArchitectureArtifacts,
): Phase4Result['gate'] {
  return {
    everyRequirementHasComponent: everyRequirementHasComponent(
      requirementIds,
      artifacts.components,
    ),
    everyEndpointHasAuthz: artifacts.apis.every((endpoint) => endpoint.authz.length > 0),
    everyRequirementObservable: everyRequirementObservable(
      requirementIds,
      artifacts.observability,
    ),
    everyScreenHasAllStates: artifacts.screens.every((screen) =>
      SCREEN_STATES.every((state) => screen.states.includes(state)),
    ),
    drAndScalingSpecified:
      artifacts.infra.rpoMinutes > 0 &&
      artifacts.infra.rtoMinutes > 0 &&
      artifacts.infra.autoscaling.length > 0 &&
      artifacts.infra.backup.length > 0,
    // Aligned with `TechChoice`: a choice counts as justified only with an ADR *and* a rationale.
    everyTechChoiceJustified: artifacts.tech.every(
      (choice) => choice.adr !== null && choice.rationale.length > 0,
    ),
    everyRequirementHasSecurityControl: everyRequirementHasSecurityControl(
      requirementIds,
      artifacts.securityBaseline,
    ),
  };
}

/**
 * The scaffolding no gate reads. It stays generated rather than analysed because nothing in the gate
 * depends on it, and asking a model to invent a frontend routing table would be cost without a check.
 */
function scaffolding(productId: string): Omit<ArchitectureSpec, keyof ArchitectureArtifacts> {
  const edges: ComponentEdge[] = [
    { from: 'comp:ui', to: 'comp:api' },
    { from: 'comp:api', to: 'comp:db' },
    { from: 'comp:api', to: 'comp:worker' },
    { from: 'comp:worker', to: 'comp:db' },
  ];
  const tables: DataTable[] = [
    {
      id: 'tbl:export',
      name: 'export',
      columns: [
        { name: 'id', type: 'uuid', nullable: false },
        { name: 'product_id', type: 'text', nullable: false },
        { name: 'title', type: 'text', nullable: false },
        { name: 'status', type: 'text', nullable: false },
        { name: 'artifact_url', type: 'text', nullable: true },
        { name: 'created_at', type: 'timestamptz', nullable: false },
      ],
      indexes: ['pk(id)', 'idx(product_id, created_at)'],
      migrationRef: 'mig:0001',
    },
  ];
  return {
    productId,
    edges,
    frontend: {
      routing: ['/', '/exports', '/settings'],
      stateManagement: 'server-state cache + local UI store',
      rendering: 'SSR shell + client hydration',
      bundleBudgetKb: 200,
    },
    tables,
    migrations: [
      { id: 'mig:0001:up', version: 1, direction: 'up', reversible: true },
      { id: 'mig:0001:down', version: 1, direction: 'down', reversible: true },
    ],
    auth: {
      identity: 'email + password',
      sessions: 'short-lived JWT with refresh rotation',
      roles: [
        { role: 'operator', permissions: ['create_export', 'view_export', 'approve_export'] },
        { role: 'viewer', permissions: ['view_export'] },
      ],
      tenancy: 'row-level security per product',
    },
    queues: [
      { id: 'q:exports', topic: 'export.requested', purpose: 'run exports asynchronously', retries: 3, idempotencyKey: 'requestId' },
    ],
    caches: [{ key: 'export:{id}', ttlSeconds: 300 }],
    storage: [{ bucket: 'exports', purpose: 'generated export artifacts' }],
    search: [{ name: 'exports_idx', fields: ['title', 'status'] }],
    workers: [
      { id: 'w:export', schedule: 'on demand', retries: 3, adapter: 'queue' },
      { id: 'w:digest', schedule: '0 8 * * 1', retries: 2, adapter: 'cron' },
    ],
    ui: {
      tokens: ['color', 'spacing', 'typography', 'radius'],
      components: ['Button', 'Table', 'Form', 'Modal', 'Toast'],
      accessibility: 'WCAG 2.2 AA',
      screens: [],
    },
    notifications: [
      { event: 'export.failed', channel: 'email', template: 'export-failed' },
      { event: 'export.succeeded', channel: 'in-app', template: 'export-succeeded' },
      { event: 'trial.ending', channel: 'email', template: 'trial-ending' },
    ],
    docs: ['README', 'API reference (OpenAPI)', 'runbooks', 'architecture decision records'],
    devTooling: ['eslint', 'prettier', 'vitest', 'tsc --noEmit', 'turbo'],
  };
}

/**
 * Phase 4 pipeline. With no analyst it reproduces the deterministic artifacts exactly and its gate
 * passes by construction. With one, the gate is computed over what the analyst returned — and can
 * fail: that is the whole point of the seam.
 */
export class ArchitecturePipeline {
  private readonly analyst: ArchitectureAnalyst | undefined;

  constructor(options: { analyst?: ArchitectureAnalyst } = {}) {
    this.analyst = options.analyst;
  }

  async run(input: ArchitectureInput): Promise<Phase4Result> {
    const requirementIds = input.requirementIds.length > 0 ? input.requirementIds : ['req-1'];
    const artifacts =
      this.analyst === undefined
        ? deterministicArchitecture(input)
        : await this.analyst({ ...input, requirementIds });

    const screens: UiScreen[] = artifacts.screens;
    const spec: ArchitectureSpec = {
      ...scaffolding(input.productId),
      components: artifacts.components,
      apis: artifacts.apis,
      observability: artifacts.observability,
      infra: artifacts.infra,
      tech: artifacts.tech,
      securityBaseline: artifacts.securityBaseline,
      ui: { ...scaffolding(input.productId).ui, screens },
    };

    return { spec, gate: architectureGate(requirementIds, artifacts) };
  }
}

export type { ArchitectureAnalyst, ArchitectureArtifacts };
export { deterministicArchitecture };
export type { ApiContract, Component, DataTable, TechChoice };
