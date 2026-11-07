import { randomUUID } from 'node:crypto';

import type { Queryable } from './queryable.js';

export interface DataTableRow {
  id: string;
  name: string;
  columns: unknown[];
}

export interface DefectRow {
  id: string;
  severity: string;
  rootCause: string;
  status: string;
}

export interface HealthCheckRow {
  id: string;
  kind: string;
  endpoint: string;
}

export interface PortfolioRow {
  id: string;
  action: string;
  rationale: string;
}

export interface ComponentRow {
  id: string;
  name: string;
  responsibility: string;
  requirementIds: string[];
  dependsOn: string[];
}

export interface ApiContractRow {
  id: string;
  componentId: string;
  method: string;
  path: string;
  authz: string;
}

export interface BuildItemRow {
  id: string;
  area: string;
  description: string;
  contractTests: string[];
}

export interface MigrationRow {
  id: string;
  version: number;
  up: string;
  down: string;
}

export interface TestCaseRow {
  id: string;
  kind: string;
  requirementId: string;
  name: string;
  /** What the test asserts; `null` only for rows written before the column existed. */
  expectation?: string | null;
}

export interface ReviewRow {
  id: string;
  kind: string;
  verdict: string;
  blockingIssues: string[];
}

export interface ReleaseRow {
  id: string;
  strategy: string;
  rollback: string;
  steps: { order: number; name: string; healthGate: string; healthChecked?: boolean }[];
}

export interface RunbookRow {
  id: string;
  trigger: string;
  steps: string[];
}

export interface ExperimentRow {
  id: string;
  hypothesis: string;
  variantA: string;
  variantB: string;
  metricId: string;
  holdoutPercent: number;
}

export interface TraceLinkRow {
  /** Optional deterministic id; a phase writer supplies one so a redelivery does not duplicate. */
  id?: string;
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  relation: string;
}

/** Persists Phase 4–8 artifacts (`docs/DATA-MODEL.md`). */
export class PostgresPhaseStore {
  constructor(private readonly pool: Queryable) {}

  async saveComponent(productId: string, component: ComponentRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO arch_component (id, product_id, name, responsibility, requirement_ids, depends_on)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, requirement_ids = EXCLUDED.requirement_ids`,
      [component.id, productId, component.name, component.responsibility, component.requirementIds, component.dependsOn],
    );
  }

  async saveApiContract(api: ApiContractRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO arch_api (id, component_id, method, path, authz) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET path = EXCLUDED.path, authz = EXCLUDED.authz`,
      [api.id, api.componentId, api.method, api.path, api.authz],
    );
  }

  async listApiContracts(componentId: string): Promise<ApiContractRow[]> {
    const result = await this.pool.query<{ id: string; component_id: string; method: string; path: string; authz: string }>(
      'SELECT id, component_id, method, path, authz FROM arch_api WHERE component_id = $1 ORDER BY id',
      [componentId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      componentId: row.component_id,
      method: row.method,
      path: row.path,
      authz: row.authz,
    }));
  }

  async saveBuildItem(productId: string, item: BuildItemRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO impl_build_item (id, product_id, area, description, contract_tests) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET description = EXCLUDED.description`,
      [item.id, productId, item.area, item.description, JSON.stringify(item.contractTests)],
    );
  }

  async saveMigration(productId: string, migration: MigrationRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO impl_migration (id, product_id, version, up_sql, down_sql) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET up_sql = EXCLUDED.up_sql, down_sql = EXCLUDED.down_sql`,
      [migration.id, productId, migration.version, migration.up, migration.down],
    );
  }

  async saveTestCase(productId: string, testCase: TestCaseRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO ver_test_case (id, product_id, kind, requirement_id, name, expectation)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, expectation = EXCLUDED.expectation`,
      [
        testCase.id,
        productId,
        testCase.kind,
        testCase.requirementId,
        testCase.name,
        testCase.expectation ?? null,
      ],
    );
  }

  async saveReview(productId: string, review: ReviewRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO ver_review (id, product_id, kind, verdict, blocking_issues) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET verdict = EXCLUDED.verdict`,
      [review.id, productId, review.kind, review.verdict, JSON.stringify(review.blockingIssues)],
    );
  }

  async saveRelease(productId: string, release: ReleaseRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO ops_release (id, product_id, strategy, rollback, steps) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET rollback = EXCLUDED.rollback, steps = EXCLUDED.steps`,
      [release.id, productId, release.strategy, release.rollback, JSON.stringify(release.steps)],
    );
  }

  async saveRunbook(productId: string, runbook: RunbookRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO ops_runbook (id, product_id, trigger, steps) VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO UPDATE SET steps = EXCLUDED.steps`,
      [runbook.id, productId, runbook.trigger, JSON.stringify(runbook.steps)],
    );
  }

  async saveExperiment(productId: string, experiment: ExperimentRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO growth_experiment (id, product_id, hypothesis, variant_a, variant_b, metric_id, holdout_percent)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET hypothesis = EXCLUDED.hypothesis`,
      [experiment.id, productId, experiment.hypothesis, experiment.variantA, experiment.variantB, experiment.metricId, experiment.holdoutPercent],
    );
  }

  async saveTraceLinks(productId: string, links: readonly TraceLinkRow[]): Promise<void> {
    if (links.length === 0) {
      return;
    }
    // One multi-row INSERT: the links belong to one write and are committed with the caller's
    // transaction (the phase writer wraps every store call in one). A single statement is atomic on
    // its own, and the natural-key conflict makes a redelivered write an update rather than a
    // duplicate. The previous BEGIN/COMMIT needed a second connection and made the call unusable
    // from inside an enclosing transaction.
    const values: unknown[] = [];
    const tuples = links.map((link, index) => {
      const base = index * 7;
      values.push(
        link.id ?? randomUUID(),
        productId,
        link.fromType,
        link.fromId,
        link.toType,
        link.toId,
        link.relation,
      );
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7})`;
    });
    await this.pool.query(
      `INSERT INTO growth_trace_link (id, product_id, from_type, from_id, to_type, to_id, relation)
       VALUES ${tuples.join(', ')}
       ON CONFLICT (id) DO NOTHING`,
      values,
    );
  }

  async saveDataTable(productId: string, table: DataTableRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO arch_data_table (id, product_id, name, columns) VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, columns = EXCLUDED.columns`,
      [table.id, productId, table.name, JSON.stringify(table.columns)],
    );
  }

  async saveDefect(productId: string, defect: DefectRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO ver_defect (id, product_id, severity, root_cause, status) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, root_cause = EXCLUDED.root_cause`,
      [defect.id, productId, defect.severity, defect.rootCause, defect.status],
    );
  }

  async saveHealthCheck(productId: string, check: HealthCheckRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO ops_health_check (id, product_id, kind, endpoint) VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, endpoint = EXCLUDED.endpoint`,
      [check.id, productId, check.kind, check.endpoint],
    );
  }

  async savePortfolio(productId: string, decision: PortfolioRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO growth_portfolio (id, product_id, action, rationale) VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO UPDATE SET action = EXCLUDED.action, rationale = EXCLUDED.rationale`,
      [decision.id, productId, decision.action, decision.rationale],
    );
  }

  async listTraceLinks(productId: string): Promise<TraceLinkRow[]> {
    const result = await this.pool.query<{
      from_type: string;
      from_id: string;
      to_type: string;
      to_id: string;
      relation: string;
    }>(
      'SELECT from_type, from_id, to_type, to_id, relation FROM growth_trace_link WHERE product_id = $1 ORDER BY from_id, to_type',
      [productId],
    );
    return result.rows.map((row) => ({
      fromType: row.from_type,
      fromId: row.from_id,
      toType: row.to_type,
      toId: row.to_id,
      relation: row.relation,
    }));
  }
}
