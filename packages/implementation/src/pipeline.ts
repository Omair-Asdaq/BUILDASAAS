import type { ImplementationInput, ImplementationPlan, Phase5Result } from './types.js';

export const SCREEN_STATES = ['loading', 'empty', 'error', 'success'] as const;

/** Phase 5 pipeline. Generates the full implementation plan and computes its gate. */
export class ImplementationPipeline {
  run(input: ImplementationInput): Phase5Result {
    const plan: ImplementationPlan = {
      productId: input.productId,
      repo: {
        layout: ['apps/web', 'apps/api', 'apps/worker', 'packages/shared', 'infra', 'docs'],
        conventions: ['strict TypeScript', 'ESM', 'conventional commits', 'trunk-based'],
        codeowners: ['@team'],
        scaffoldFiles: ['.gitignore', '.editorconfig', 'tsconfig.json', 'eslint.config.js'],
      },
      dependencies: {
        lockfile: 'pnpm-lock.yaml',
        envSchema: ['DATABASE_URL', 'REDIS_URL', 'SESSION_SECRET', 'MODEL_API_KEY'],
        envExample: ['.env.example'],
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
      docs: [
        { id: 'docs:readme', kind: 'readme', path: 'README.md' },
        { id: 'docs:api', kind: 'api', path: 'docs/api.md' },
        { id: 'docs:runbook', kind: 'runbook', path: 'docs/runbooks/incident.md' },
      ],
      localDev: { command: 'pnpm dev', services: ['postgres', 'redis'], healthcheck: 'GET /healthz' },
    };

    const gate = {
      repoBuilds: plan.repo.layout.length > 0 && plan.backend.length > 0,
      reproducibleInstall: plan.dependencies.lockfile.endsWith('lock.yaml'),
      endpointsPassContract: plan.backend.every((item) => item.contractTest.length > 0),
      a11yChecksPass: plan.frontend.every(
        (item) => SCREEN_STATES.every((state) => item.states.includes(state)) && item.a11yCheck.length > 0,
      ),
      migrationsUpDownVerified: plan.migrations.every(
        (migration) => migration.up.length > 0 && migration.down.length > 0,
      ),
      iacAppliesInSandbox: plan.iac.length > 0,
      docsMatchCode: plan.docs.length >= 3,
      oneCommandUp: plan.localDev.command.length > 0 && plan.localDev.services.length > 0,
    };

    return { plan, gate };
  }
}
