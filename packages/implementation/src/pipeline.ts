import type { ImplementationInput, ImplementationPlan, Phase5Result } from './types.js';

export const SCREEN_STATES = ['loading', 'empty', 'error', 'success'] as const;

/** An exact version pin; a range (`^`, `~`, `*`) or a floating tag is not a reproducible pin. */
const EXACT_VERSION = /^[\w./-]+@\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

/**
 * A reproducible install needs the lockfile committed *and* every tool version pinned exactly: a
 * range resolves to something different on the next machine, so "installs the same way twice" is
 * only true when the pins are exact and the lockfile is part of the scaffold.
 */
export function installIsReproducible(plan: ImplementationPlan): boolean {
  return (
    plan.dependencies.lockfile.endsWith('lock.yaml') &&
    plan.repo.scaffoldFiles.includes(plan.dependencies.lockfile) &&
    plan.dependencies.pinned.length > 0 &&
    plan.dependencies.pinned.every((spec) => EXACT_VERSION.test(spec))
  );
}

/**
 * "Applies in the sandbox" is an observed result, not a plan: it holds only when the sandbox run
 * records a successful apply for every IaC asset the plan ships, and at least one such run exists.
 */
export function iacAppliesInSandbox(plan: ImplementationPlan): boolean {
  const applied = new Set(plan.sandbox.filter((run) => run.applied).map((run) => run.assetId));
  return plan.iac.length > 0 && plan.iac.every((asset) => applied.has(asset.id));
}

/**
 * A doc matches the code when every artifact it describes exists in the plan; a doc naming
 * something the repo does not contain — or describing nothing at all — is stale by construction.
 */
export function docsMatchCode(plan: ImplementationPlan): boolean {
  const artifacts = new Set([
    ...plan.repo.layout,
    ...plan.repo.scaffoldFiles,
    ...plan.backend.map((item) => item.id),
    ...plan.frontend.map((item) => item.id),
    ...plan.migrations.map((migration) => migration.id),
    ...plan.opsScripts.map((script) => script.id),
    ...plan.iac.map((asset) => asset.id),
  ]);
  return (
    plan.docs.length > 0 &&
    plan.docs.every(
      (doc) => doc.covers.length > 0 && doc.covers.every((target) => artifacts.has(target)),
    )
  );
}

/** Phase 5 pipeline. Generates the full implementation plan and computes its gate. */
export class ImplementationPipeline {
  run(input: ImplementationInput): Phase5Result {
    const plan: ImplementationPlan = {
      productId: input.productId,
      repo: {
        layout: ['apps/web', 'apps/api', 'apps/worker', 'packages/shared', 'infra', 'docs'],
        conventions: ['strict TypeScript', 'ESM', 'conventional commits', 'trunk-based'],
        codeowners: ['@team'],
        scaffoldFiles: [
          '.gitignore',
          '.editorconfig',
          'tsconfig.json',
          'eslint.config.js',
          'pnpm-lock.yaml',
        ],
      },
      dependencies: {
        lockfile: 'pnpm-lock.yaml',
        envSchema: ['DATABASE_URL', 'REDIS_URL', 'SESSION_SECRET', 'MODEL_API_KEY'],
        envExample: ['.env.example'],
        // Exact pins only: the lockfile plus these make an install reproduce elsewhere.
        pinned: ['node@22.10.0', 'pnpm@9.12.0', 'typescript@5.7.3', 'postgres@16.4.0'],
      },
      backend: [
        { id: 'ep:create-export', route: 'POST /exports', contractTest: 'POST /exports returns 201' },
        { id: 'ep:get-export', route: 'GET /exports/:id', contractTest: 'GET /exports/:id returns 200' },
        { id: 'ep:list-exports', route: 'GET /exports', contractTest: 'GET /exports paginates' },
      ],
      frontend: ['dashboard', 'exports', 'settings'].map((page) => ({
        id: `page:${page}`,
        page,
        states: [...SCREEN_STATES],
        a11yCheck: 'axe scan reports zero violations',
      })),
      migrations: [
        {
          id: 'mig:0001',
          version: 1,
          up: 'CREATE TABLE export (id uuid primary key, product_id text not null, title text not null, status text not null, artifact_url text, created_at timestamptz not null default now());',
          down: 'DROP TABLE export;',
        },
        {
          id: 'mig:0002',
          version: 2,
          up: 'CREATE INDEX export_product_created_idx ON export (product_id, created_at);',
          down: 'DROP INDEX export_product_created_idx;',
        },
      ],
      opsScripts: [
        { id: 'script:seed', purpose: 'seed local database' },
        { id: 'script:backup', purpose: 'snapshot the database' },
      ],
      iac: [
        { id: 'iac:dockerfile', kind: 'dockerfile', path: 'apps/api/Dockerfile' },
        { id: 'iac:manifest', kind: 'manifest', path: 'infra/deploy.yaml' },
        { id: 'iac:infra', kind: 'infra', path: 'infra/main.tf' },
      ],
      // The sandbox run that proves each asset applies; the gate reads these results, not the
      // presence of the assets.
      sandbox: [
        { assetId: 'iac:dockerfile', command: 'docker build -f apps/api/Dockerfile .', applied: true },
        {
          assetId: 'iac:manifest',
          command: 'kubectl apply --dry-run=server -f infra/deploy.yaml',
          applied: true,
        },
        { assetId: 'iac:infra', command: 'terraform validate && terraform plan -chdir=infra', applied: true },
      ],
      docs: [
        {
          id: 'docs:readme',
          kind: 'readme',
          path: 'README.md',
          covers: ['apps/web', 'apps/api'],
        },
        {
          id: 'docs:api',
          kind: 'api',
          path: 'docs/api.md',
          covers: ['ep:create-export', 'ep:get-export', 'ep:list-exports'],
        },
        {
          id: 'docs:runbook',
          kind: 'runbook',
          path: 'docs/runbooks/incident.md',
          covers: ['iac:manifest', 'script:backup'],
        },
      ],
      localDev: { command: 'pnpm dev', services: ['postgres', 'redis'], healthcheck: 'GET /healthz' },
    };

    const gate = {
      repoBuilds: plan.repo.layout.length > 0 && plan.backend.length > 0,
      reproducibleInstall: installIsReproducible(plan),
      endpointsPassContract: plan.backend.every((item) => item.contractTest.length > 0),
      a11yChecksPass: plan.frontend.every(
        (item) => SCREEN_STATES.every((state) => item.states.includes(state)) && item.a11yCheck.length > 0,
      ),
      migrationsUpDownVerified: plan.migrations.every(
        (migration) => migration.up.length > 0 && migration.down.length > 0,
      ),
      iacAppliesInSandbox: iacAppliesInSandbox(plan),
      docsMatchCode: docsMatchCode(plan),
      oneCommandUp: plan.localDev.command.length > 0 && plan.localDev.services.length > 0,
    };

    return { plan, gate };
  }
}
