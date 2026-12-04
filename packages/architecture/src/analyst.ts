import { SCREEN_STATES } from './types.js';
import type {
  ApiContract,
  ArchitectureInput,
  Component,
  InfraPlan,
  ObservabilityDesign,
  ObservedSignal,
  SecurityControl,
  Slo,
  TechChoice,
  UiScreen,
} from './types.js';

const DEFAULT_SCREENS = ['dashboard', 'exports', 'settings'] as const;

/**
 * Requirement ids follow the PRD convention `<product>:<kind>-<n>`, so the kind (and therefore the
 * observability binding) is readable from the id itself.
 */
export function requirementKind(requirementId: string): 'functional' | 'nonfunctional' | null {
  const tail = requirementId.slice(requirementId.lastIndexOf(':') + 1).toLowerCase();
  if (tail.startsWith('nfr')) {
    return 'nonfunctional';
  }
  if (tail.startsWith('req')) {
    return 'functional';
  }
  return null;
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
 * The part of the Phase-4 artifact the gate is computed over. A phase cannot claim to have
 * *designed* an architecture by checking constants it wrote itself, so these are the values an
 * analyst — a model, a human, another system — is asked to supply, and the gate measures what came
 * back. Everything else in `ArchitectureSpec` (frontend, tables, auth, queues, …) is scaffolding
 * that no gate reads.
 */
export interface ArchitectureArtifacts {
  components: Component[];
  apis: ApiContract[];
  observability: ObservabilityDesign;
  screens: UiScreen[];
  infra: InfraPlan;
  tech: TechChoice[];
  securityBaseline: SecurityControl[];
}

/**
 * Something that produces Phase-4 artifacts for a set of requirements. Injected, never imported by
 * the pipeline: the pipeline holds the gate, the analyst holds the judgement.
 */
export type ArchitectureAnalyst = (
  input: ArchitectureInput,
) => ArchitectureArtifacts | Promise<ArchitectureArtifacts>;

export function architectureComponents(requirementIds: readonly string[]): Component[] {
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

function architectureApis(): ApiContract[] {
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

/**
 * Every SLI/SLO/alert names the requirements it watches, and `requirementCoverage` is the union of
 * those bindings — not a copy of the input. A requirement whose kind cannot be read from its id
 * binds to nothing, so it stays uncovered and fails the gate rather than being assumed observable.
 */
function architectureObservability(requirementIds: readonly string[]): ObservabilityDesign {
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

function architectureInfra(): InfraPlan {
  return {
    environments: ['staging', 'prod'],
    ciPipeline: ['install', 'build', 'typecheck', 'lint', 'test'],
    secretRefs: ['secret:db_url', 'secret:session_secret', 'secret:provider_keys'],
    rpoMinutes: 15,
    rtoMinutes: 60,
    autoscaling: 'cpu > 70% for 5m, min 2 max 10 replicas',
    backup: 'nightly snapshot + PITR',
  };
}

function architectureTech(): TechChoice[] {
  return [
    { area: 'runtime', choice: 'TypeScript on Node.js', rationale: 'one language across the stack', adr: 'ADR 0001' },
    { area: 'control-plane', choice: 'Postgres + BullMQ', rationale: 'durable stages with low ops overhead', adr: 'ADR 0002' },
    { area: 'model-access', choice: 'internal ModelGateway', rationale: 'provider independence and cost control', adr: 'ADR 0003' },
    { area: 'memory', choice: 'Postgres + pgvector', rationale: 'relational truth plus semantic recall', adr: 'ADR 0004' },
    { area: 'execution', choice: 'Docker sandboxes', rationale: 'isolate untrusted code', adr: 'ADR 0005' },
  ];
}

/**
 * The baseline used when no analyst is supplied: byte-for-byte the artifacts this package generated
 * before the seam existed, so injecting nothing changes nothing.
 */
export function deterministicArchitecture(input: ArchitectureInput): ArchitectureArtifacts {
  const requirementIds = input.requirementIds.length > 0 ? input.requirementIds : ['req-1'];
  return {
    components: architectureComponents(requirementIds),
    apis: architectureApis(),
    observability: architectureObservability(requirementIds),
    screens: (input.screens ?? [...DEFAULT_SCREENS]).map((name) => ({
      name,
      states: [...SCREEN_STATES],
    })),
    infra: architectureInfra(),
    tech: architectureTech(),
    securityBaseline: SECURITY_BASELINE_CHECKS.map((check) => ({
      id: check.id,
      description: check.description,
      appliesTo: [...requirementIds],
    })),
  };
}
