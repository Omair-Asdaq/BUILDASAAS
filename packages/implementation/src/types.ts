/** Phase 5 — Implementation (ROADMAP 5.1–5.8). Complete, deterministic generation. */

export interface ImplementationInput {
  productId: string;
  componentIds: string[];
  requirementIds: string[];
}

export interface RepoPlan {
  layout: string[];
  conventions: string[];
  codeowners: string[];
  scaffoldFiles: string[];
}

export interface DependencyPlan {
  lockfile: string;
  envSchema: string[];
  envExample: string[];
}

export interface BackendBuildItem {
  id: string;
  route: string;
  contractTest: string;
}

export interface FrontendBuildItem {
  id: string;
  page: string;
  states: string[];
  a11yCheck: string;
}

export interface MigrationScript {
  id: string;
  version: number;
  up: string;
  down: string;
}

export interface OpsScript {
  id: string;
  purpose: string;
}

export interface IacAsset {
  id: string;
  kind: 'dockerfile' | 'manifest' | 'infra';
  path: string;
}

export interface DocsArtifact {
  id: string;
  kind: 'readme' | 'api' | 'runbook';
  path: string;
}

export interface LocalDevStack {
  command: string;
  services: string[];
  healthcheck: string;
}

export interface ImplementationPlan {
  productId: string;
  repo: RepoPlan;
  dependencies: DependencyPlan;
  backend: BackendBuildItem[];
  frontend: FrontendBuildItem[];
  migrations: MigrationScript[];
  opsScripts: OpsScript[];
  iac: IacAsset[];
  docs: DocsArtifact[];
  localDev: LocalDevStack;
}

export interface Phase5Gate {
  repoBuilds: boolean;
  reproducibleInstall: boolean;
  endpointsPassContract: boolean;
  a11yChecksPass: boolean;
  migrationsUpDownVerified: boolean;
  iacAppliesInSandbox: boolean;
  docsMatchCode: boolean;
  oneCommandUp: boolean;
}

export interface Phase5Result {
  plan: ImplementationPlan;
  gate: Phase5Gate;
}
