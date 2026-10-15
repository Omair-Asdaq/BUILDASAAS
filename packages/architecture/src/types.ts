/** Phase 4 — Architecture & Design (ROADMAP 4.1–4.12). Complete, deterministic generation. */

export interface ArchitectureInput {
  productId: string;
  requirementIds: string[];
  /** Optional: screen names to design; defaults to the product's core screens. */
  screens?: string[];
}

export interface Component {
  id: string;
  name: string;
  responsibility: string;
  requirementIds: string[];
  dependsOn: string[];
}

export interface ComponentEdge {
  from: string;
  to: string;
}

export interface FrontendArch {
  routing: string[];
  stateManagement: string;
  rendering: string;
  bundleBudgetKb: number;
}

export interface ApiContract {
  id: string;
  componentId: string;
  method: string;
  path: string;
  /** Authz is mandatory on every endpoint (ROADMAP 4.3). */
  authz: string;
  requestSchema: string;
  responseSchema: string;
  errors: string[];
}

export interface ColumnDef {
  name: string;
  type: string;
  nullable: boolean;
}

export interface DataTable {
  id: string;
  name: string;
  columns: ColumnDef[];
  indexes: string[];
  migrationRef: string;
}

export interface MigrationStep {
  id: string;
  version: number;
  direction: 'up' | 'down';
  reversible: boolean;
}

export interface RolePermission {
  role: string;
  permissions: string[];
}

export interface AuthModel {
  identity: string;
  sessions: string;
  roles: RolePermission[];
  tenancy: string;
}

export interface QueueDef {
  id: string;
  topic: string;
  purpose: string;
  retries: number;
  idempotencyKey: string;
}

export interface CacheDef {
  key: string;
  ttlSeconds: number;
}

export interface StorageDef {
  bucket: string;
  purpose: string;
}

export interface SearchIndex {
  name: string;
  fields: string[];
}

/**
 * An observability signal and the requirement ids it actually watches. Bindings are declared per
 * signal so `requirementCoverage` is derived from them rather than assumed for every requirement.
 */
export interface ObservedSignal {
  name: string;
  requirementIds: string[];
}

export interface Slo extends ObservedSignal {
  target: number;
}

export interface ObservabilityDesign {
  slis: ObservedSignal[];
  slos: Slo[];
  dashboards: string[];
  alerts: ObservedSignal[];
  /** Requirement ids that are observable — the union of the signals' own bindings (ROADMAP 4.7). */
  requirementCoverage: string[];
}

export interface WorkerDef {
  id: string;
  schedule: string;
  retries: number;
  adapter: string;
}

export interface InfraPlan {
  environments: string[];
  ciPipeline: string[];
  secretRefs: string[];
  rpoMinutes: number;
  rtoMinutes: number;
  autoscaling: string;
  backup: string;
}

export interface TechChoice {
  area: string;
  choice: string;
  rationale: string;
  adr: string | null;
}

export const SCREEN_STATES = ['loading', 'empty', 'error', 'success'] as const;
export type ScreenState = (typeof SCREEN_STATES)[number];

export interface UiScreen {
  name: string;
  states: ScreenState[];
}

export interface UiDesignSystem {
  tokens: string[];
  components: string[];
  accessibility: string;
  screens: UiScreen[];
}

export interface NotificationMatrixEntry {
  event: string;
  channel: string;
  template: string;
}

/** A security control every generated product must carry, mapped to the requirements it covers. */
export interface SecurityControl {
  id: string;
  description: string;
  appliesTo: string[];
}

export interface ArchitectureSpec {
  productId: string;
  components: Component[];
  edges: ComponentEdge[];
  frontend: FrontendArch;
  apis: ApiContract[];
  tables: DataTable[];
  migrations: MigrationStep[];
  auth: AuthModel;
  queues: QueueDef[];
  caches: CacheDef[];
  storage: StorageDef[];
  search: SearchIndex[];
  observability: ObservabilityDesign;
  workers: WorkerDef[];
  infra: InfraPlan;
  tech: TechChoice[];
  ui: UiDesignSystem;
  notifications: NotificationMatrixEntry[];
  /** Secure-by-default checklist emitted with every product. */
  securityBaseline: SecurityControl[];
  docs: string[];
  devTooling: string[];
}

export interface Phase4Gate {
  everyRequirementHasComponent: boolean;
  everyEndpointHasAuthz: boolean;
  everyRequirementObservable: boolean;
  everyScreenHasAllStates: boolean;
  drAndScalingSpecified: boolean;
  everyTechChoiceJustified: boolean;
  everyRequirementHasSecurityControl: boolean;
}

export interface Phase4Result {
  spec: ArchitectureSpec;
  gate: Phase4Gate;
}
