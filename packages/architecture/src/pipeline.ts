import { SCREEN_STATES } from './types.js';
import type {
  ApiContract,
  ArchitectureInput,
  ArchitectureSpec,
  Component,
  DataTable,
  ObservabilityDesign,
  ObservedSignal,
  Phase4Result,
  SecurityControl,
  Slo,
  TechChoice,
  UiScreen,
} from './types.js';

const DEFAULT_SCREENS = ['dashboard', 'exports', 'settings'] as const;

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

/**
 * Requirement ids follow the PRD convention `<product>:<kind>-<n>`, so the kind (and therefore the
 * observability binding) is readable from the id itself.
 */
function requirementKind(requirementId: string): 'functional' | 'nonfunctional' | null {
  const tail = requirementId.slice(requirementId.lastIndexOf(':') + 1).toLowerCase();
  if (tail.startsWith('nfr')) {
    return 'nonfunctional';
  }
  if (tail.startsWith('req')) {
    return 'functional';
  }
  return null;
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

/** The secure-by-default baseline emitted with every generated product. */
export const SECURITY_BASELINE_CHECKS: { id: string; description: string }[] = [
  { id: 'sec:authz', description: 'authorization is required on every endpoint (least privilege)' },
  { id: 'sec:input-validation', description: 'all external input is validated and length-bounded' },
  { id: 'sec:secrets', description: 'no literal secrets; values come from secret refs only' },
  { id: 'sec:db', description: 'every database access is parameterized (no string-built SQL)' },
  { id: 'sec:cookies', description: 'session cookies are Secure, HttpOnly and SameSite' },
  { id: 'sec:cors', description: 'no wildcard CORS origin; explicit allowlist only' },
  { id: 'sec:egress', description: 'outbound network is deny-by-default with an allowlist' },
  { id: 'sec:deps', description: 'dependencies are pinned and scanned' },
];

/**
 * Phase 4 pipeline. Generates the full architecture artifact for the requested requirements
 * and computes its gate. Deterministic.
 */
export class ArchitecturePipeline {
  run(input: ArchitectureInput): Phase4Result {
    const requirementIds = input.requirementIds.length > 0 ? input.requirementIds : ['req-1'];
    const screens: UiScreen[] = (input.screens ?? [...DEFAULT_SCREENS]).map((name) => ({
      name,
      states: [...SCREEN_STATES],
    }));

    const components = this.components(requirementIds);
    const apis = this.apis();
    const tables = this.tables();
    const tech = this.tech();

    const spec: ArchitectureSpec = {
      productId: input.productId,
      components,
      edges: [
        { from: 'comp:ui', to: 'comp:api' },
        { from: 'comp:api', to: 'comp:db' },
        { from: 'comp:api', to: 'comp:worker' },
        { from: 'comp:worker', to: 'comp:db' },
      ],
      frontend: {
        routing: ['/', '/exports', '/settings'],
        stateManagement: 'server-state cache + local UI store',
        rendering: 'SSR shell + client hydration',
        bundleBudgetKb: 200,
      },
      apis,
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
      observability: this.observability(requirementIds),
      workers: [
        { id: 'w:export', schedule: 'on demand', retries: 3, adapter: 'queue' },
        { id: 'w:digest', schedule: '0 8 * * 1', retries: 2, adapter: 'cron' },
      ],
      infra: {
        environments: ['staging', 'prod'],
        ciPipeline: ['install', 'build', 'typecheck', 'lint', 'test'],
        secretRefs: ['secret:db_url', 'secret:session_secret', 'secret:provider_keys'],
        rpoMinutes: 15,
        rtoMinutes: 60,
        autoscaling: 'cpu > 70% for 5m, min 2 max 10 replicas',
        backup: 'nightly snapshot + PITR',
      },
      tech,
      ui: {
        tokens: ['color', 'spacing', 'typography', 'radius'],
        components: ['Button', 'Table', 'Form', 'Modal', 'Toast'],
        accessibility: 'WCAG 2.2 AA',
        screens,
      },
      notifications: [
        { event: 'export.failed', channel: 'email', template: 'export-failed' },
        { event: 'export.succeeded', channel: 'in-app', template: 'export-succeeded' },
        { event: 'trial.ending', channel: 'email', template: 'trial-ending' },
      ],
      securityBaseline: SECURITY_BASELINE_CHECKS.map((check) => ({
        id: check.id,
        description: check.description,
        appliesTo: [...requirementIds],
      })),
      docs: ['README', 'API reference (OpenAPI)', 'runbooks', 'architecture decision records'],
      devTooling: ['eslint', 'prettier', 'vitest', 'tsc --noEmit', 'turbo'],
    };

    const gate = {
      everyRequirementHasComponent: everyRequirementHasComponent(requirementIds, components),
      everyEndpointHasAuthz: apis.every((endpoint) => endpoint.authz.length > 0),
      everyRequirementObservable: everyRequirementObservable(requirementIds, spec.observability),
      everyScreenHasAllStates: screens.every((screen) =>
        SCREEN_STATES.every((state) => screen.states.includes(state)),
      ),
      drAndScalingSpecified:
        spec.infra.rpoMinutes > 0 &&
        spec.infra.rtoMinutes > 0 &&
        spec.infra.autoscaling.length > 0 &&
        spec.infra.backup.length > 0,
      // Aligned with `TechChoice`: a choice counts as justified only with an ADR *and* a rationale.
      everyTechChoiceJustified: tech.every(
        (choice) => choice.adr !== null && choice.rationale.length > 0,
      ),
      everyRequirementHasSecurityControl: everyRequirementHasSecurityControl(
        requirementIds,
        spec.securityBaseline,
      ),
    };

    return { spec, gate };
  }

  private components(requirementIds: readonly string[]): Component[] {
    return [
      {
        id: 'comp:api',
        name: 'API service',
        responsibility: 'synchronous request handling and authz',
        requirementIds: [...requirementIds],
        dependsOn: [],
      },
      { id: 'comp:worker', name: 'Worker', responsibility: 'asynchronous jobs', requirementIds: [], dependsOn: [] },
      { id: 'comp:ui', name: 'Web UI', responsibility: 'user interface', requirementIds: [], dependsOn: ['comp:api'] },
      { id: 'comp:db', name: 'Database', responsibility: 'persistence', requirementIds: [], dependsOn: [] },
    ];
  }

  private apis(): ApiContract[] {
    return [
      {
        id: 'api:create-export',
        componentId: 'comp:api',
        method: 'POST',
        path: '/exports',
        authz: 'role:operator',
        requestSchema: '{ title: string }',
        responseSchema: '{ id: string, status: string }',
        errors: ['400 validation', '403 forbidden'],
      },
      {
        id: 'api:get-export',
        componentId: 'comp:api',
        method: 'GET',
        path: '/exports/:id',
        authz: 'role:viewer',
        requestSchema: 'path: { id }',
        responseSchema: '{ id, status, artifactUrl }',
        errors: ['404 not found'],
      },
      {
        id: 'api:list-exports',
        componentId: 'comp:api',
        method: 'GET',
        path: '/exports',
        authz: 'role:viewer',
        requestSchema: 'query: { cursor?, limit? }',
        responseSchema: '{ items: [], nextCursor: string|null }',
        errors: ['400 bad cursor'],
      },
    ];
  }

  private tables(): DataTable[] {
    return [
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
  }

  /**
   * Every SLI/SLO/alert names the requirements it watches, and `requirementCoverage` is the union
   * of those bindings — not a copy of the input. A requirement whose kind cannot be read from its
   * id binds to nothing, so it stays uncovered and fails the gate rather than being assumed
   * observable.
   */
  private observability(requirementIds: readonly string[]): ObservabilityDesign {
    const functional = requirementIds.filter((id) => requirementKind(id) === 'functional');
    const nonfunctional = requirementIds.filter((id) => requirementKind(id) === 'nonfunctional');
    const all = [...functional, ...nonfunctional];

    const slis: ObservedSignal[] = [
      { name: 'availability', requirementIds: [...all] },
      { name: 'request latency', requirementIds: [...nonfunctional] },
      { name: 'job success rate', requirementIds: [...nonfunctional] },
    ];
    const slos: Slo[] = [
      { name: 'availability', target: 0.999, requirementIds: [...all] },
      { name: 'p95 latency (ms)', target: 300, requirementIds: [...nonfunctional] },
      { name: 'job success rate', target: 0.99, requirementIds: [...nonfunctional] },
    ];
    const alerts: ObservedSignal[] = [
      { name: 'error-rate', requirementIds: [...functional] },
      { name: 'latency', requirementIds: [...nonfunctional] },
      { name: 'job-failures', requirementIds: [...nonfunctional] },
    ];
    const requirementCoverage = [
      ...new Set([...slis, ...slos, ...alerts].flatMap((signal) => signal.requirementIds)),
    ];

    return {
      slis,
      slos,
      dashboards: ['service health', 'product KPIs'],
      alerts,
      requirementCoverage,
    };
  }

  private tech(): TechChoice[] {
    return [
      { area: 'runtime', choice: 'TypeScript on Node.js', rationale: 'one language across the stack', adr: 'ADR 0001' },
      { area: 'control-plane', choice: 'Postgres + BullMQ', rationale: 'durable stages with low ops overhead', adr: 'ADR 0002' },
      { area: 'model-access', choice: 'internal ModelGateway', rationale: 'provider independence and cost control', adr: 'ADR 0003' },
      { area: 'memory', choice: 'Postgres + pgvector', rationale: 'relational truth plus semantic recall', adr: 'ADR 0004' },
      { area: 'execution', choice: 'Docker sandboxes', rationale: 'isolate untrusted code', adr: 'ADR 0005' },
    ];
  }
}
