import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

import {
  PostgresConceptStore,
  PostgresPhaseStore,
  PostgresResearchStore,
  PostgresSpecStore,
  withTransaction,
} from '@buildasaas/memory';
import type { Queryable } from '@buildasaas/memory';

import type { MasterResult } from './types.js';

/** A deterministic UUID (v5-shaped) so a redelivered persist updates rather than duplicates. */
export function stableUuid(seed: string): string {
  const hex = createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 32);
  const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Prefix every generated id with the run id. The deterministic pipelines mint natural ids
 * (`problem-1`, `concept-opp-problem-1`) so two runs over the same corpus would collide; scoping
 * makes the product of a run its own durable entity. The product id is rewritten through every
 * derived id (`<productId>:req-1`, `requirement:<reqId>`), so the traceability backbone stays
 * internally consistent.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Every object's `id` is a durable entity id; scope it to the run. UUIDs are skipped because a
 * `raw_doc.id` column is a UUID, and prefixing one would make the insert fail rather than scope it.
 * References (`componentId`, `dependsOn`, `requirementIds`, trace-link ends) are strings equal to a
 * mapped id and are rewritten by the same table.
 */
function collectEntityIds(value: unknown, runId: string, ids: Map<string, string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectEntityIds(entry, runId, ids);
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'id' && typeof entry === 'string' && !UUID.test(entry)) {
      ids.set(entry, `${runId}:${entry}`);
    } else {
      collectEntityIds(entry, runId, ids);
    }
  }
}

export function scopeMasterResult(result: MasterResult, runId: string): MasterResult {
  const scoped = structuredClone(result);
  const oldProductId = scoped.productId;
  const newProductId = `${runId}:${oldProductId}`;
  const ids = new Map<string, string>();
  collectEntityIds(scoped, runId, ids);
  ids.set(oldProductId, newProductId);
  const ordered = [...ids.entries()].sort((a, b) => b[0].length - a[0].length);
  // One alternation, longest id first, matched only at a token boundary. Sequential replacement
  // would rewrite the prefix it had just inserted (`opp-problem-1` → `run:opp-problem-1` → …).
  const alternation = ordered.map(([from]) => from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const token = new RegExp(`(^|[:/])(${alternation})(?=[:/]|$)`, 'g');

  const rewrite = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const exact = ids.get(value);
      if (exact !== undefined) {
        return exact;
      }
      return value.replace(
        token,
        (_match, prefix: string, id: string) => `${prefix}${ids.get(id) ?? id}`,
      );
    }
    if (Array.isArray(value)) {
      return value.map((entry) => rewrite(entry));
    }
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
          key,
          rewrite(entry),
        ]),
      );
    }
    return value;
  };

  const rewritten = rewrite(scoped) as MasterResult;
  rewritten.productId = newProductId;
  return rewritten;
}

export interface PhasePersistReport {
  runId: string;
  productId: string;
  /** Row counts by table, including `phase_run` itself. */
  rows: Record<string, number>;
}

const PHASES = [
  'phase1',
  'phase2',
  'phase3',
  'phase4',
  'phase5',
  'phase6',
  'phase7',
  'phase8',
] as const;

function resultPhase(result: MasterResult, phase: (typeof PHASES)[number]): unknown {
  return result[phase];
}

function gateOf(result: MasterResult, phase: (typeof PHASES)[number]): unknown {
  if (phase === 'phase1') return result.phase1.gate;
  if (phase === 'phase2') return result.phase2.gate;
  if (phase === 'phase3') return result.phase3.gate;
  if (phase === 'phase4') return result.phase4.gate;
  if (phase === 'phase5') return result.phase5.gate;
  if (phase === 'phase6') return result.phase6.gate;
  if (phase === 'phase7') return result.phase7.gate;
  return result.phase8.gate;
}

/**
 * Writes the complete `MasterResult` and its relational projection.
 *
 * The caller owns the transaction: `persistMasterResult` opens one over the whole run, so a failure
 * in any phase leaves no half-written product. Every id that is not derived from the run-scoped
 * product id is deterministic (`stableUuid`), so re-running the persist step is an idempotent update.
 */
export async function persistMasterResultIn(
  db: Queryable,
  runId: string,
  result: MasterResult,
): Promise<PhasePersistReport> {
  const scoped = scopeMasterResult(result, runId);
  const productId = scoped.productId;
  const rows: Record<string, number> = {};
  const bump = (table: string, count = 1): void => {
    rows[table] = (rows[table] ?? 0) + count;
  };

  for (const phase of PHASES) {
    await db.query(
      `INSERT INTO phase_run (run_id, phase, product_id, artifact, gate)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (run_id, phase, product_id) DO UPDATE
         SET artifact = EXCLUDED.artifact, gate = EXCLUDED.gate, updated_at = now()`,
      [runId, phase, productId, JSON.stringify(resultPhase(scoped, phase)), JSON.stringify(gateOf(scoped, phase))],
    );
    bump('phase_run');
  }

  const research = new PostgresResearchStore(db);
  const concepts = new PostgresConceptStore(db);
  const spec = new PostgresSpecStore(db);
  const phases = new PostgresPhaseStore(db);

  for (const source of scoped.phase1.sources) {
    await research.saveSource(source);
    bump('source');
  }
  for (const doc of scoped.phase1.docs) {
    await research.saveRawDoc(doc);
    bump('raw_doc');
  }
  for (const problem of scoped.phase1.problems) {
    await research.saveProblem(problem);
    bump('problem');
  }
  for (const signal of scoped.phase1.signals) {
    await research.saveSignal(
      signal,
      stableUuid(`${runId}:signal:${signal.problemId}:${signal.rubricVersion}`),
    );
    bump('signal');
  }
  for (const opportunity of scoped.phase1.opportunities) {
    await research.saveOpportunity(opportunity);
    bump('opportunity');
  }
  for (const evidence of scoped.phase1.evidence) {
    await research.saveEvidenceBundle(
      evidence,
      stableUuid(`${runId}:evidence:${evidence.opportunityId}`),
    );
    bump('evidence_bundle');
  }

  for (const concept of scoped.phase2.concepts) {
    await concepts.saveConcept(concept);
    bump('concept');
  }
  for (const score of scoped.phase2.scores) {
    await concepts.saveScore(
      score,
      stableUuid(`${runId}:score:${score.conceptId}:${score.weightsVersion}`),
    );
    bump('concept_score');
  }
  for (const dissent of scoped.phase2.dissent) {
    await concepts.saveDissent(
      dissent,
      stableUuid(`${runId}:dissent:${dissent.conceptId}:${dissent.critic}`),
    );
    bump('dissent');
  }

  for (const persona of scoped.phase3.spec.personas) {
    await spec.savePersona(persona, productId);
    bump('persona');
  }
  for (const job of scoped.phase3.spec.jobs) {
    await spec.saveJob(job);
    bump('job');
  }
  for (const journey of scoped.phase3.spec.journeys) {
    await spec.saveJourney(journey);
    bump('journey');
  }
  for (const requirement of scoped.phase3.spec.requirements) {
    await spec.saveRequirement(requirement, productId);
    bump('requirement');
  }
  for (const metric of scoped.phase3.spec.metrics) {
    await spec.saveMetric(metric, productId);
    bump('metric');
  }
  await spec.savePricingPlan(productId, scoped.phase3.spec.pricing);
  bump('pricing_plan');

  for (const component of scoped.phase4.spec.components) {
    await phases.saveComponent(productId, {
      id: component.id,
      name: component.name,
      responsibility: component.responsibility,
      requirementIds: component.requirementIds,
      dependsOn: component.dependsOn,
    });
    bump('arch_component');
  }
  for (const api of scoped.phase4.spec.apis) {
    await phases.saveApiContract({
      id: api.id,
      componentId: api.componentId,
      method: api.method,
      path: api.path,
      authz: api.authz,
    });
    bump('arch_api');
  }
  for (const table of scoped.phase4.spec.tables) {
    await phases.saveDataTable(productId, {
      id: table.id,
      name: table.name,
      columns: table.columns,
    });
    bump('arch_data_table');
  }

  for (const item of scoped.phase5.plan.backend) {
    await phases.saveBuildItem(productId, {
      id: item.id,
      area: 'backend',
      description: item.route,
      contractTests: [item.contractTest],
    });
    bump('impl_build_item');
  }
  for (const item of scoped.phase5.plan.frontend) {
    await phases.saveBuildItem(productId, {
      id: item.id,
      area: 'frontend',
      description: item.page,
      contractTests: item.states,
    });
    bump('impl_build_item');
  }
  for (const asset of scoped.phase5.plan.iac) {
    await phases.saveBuildItem(productId, {
      id: asset.id,
      area: `iac:${asset.kind}`,
      description: asset.path,
      contractTests: [],
    });
    bump('impl_build_item');
  }
  for (const doc of scoped.phase5.plan.docs) {
    await phases.saveBuildItem(productId, {
      id: doc.id,
      area: `docs:${doc.kind}`,
      description: doc.path,
      contractTests: [],
    });
    bump('impl_build_item');
  }
  for (const migration of scoped.phase5.plan.migrations) {
    await phases.saveMigration(productId, {
      id: migration.id,
      version: migration.version,
      up: migration.up,
      down: migration.down,
    });
    bump('impl_migration');
  }

  for (const testCase of scoped.phase6.testCases) {
    await phases.saveTestCase(productId, {
      id: testCase.id,
      kind: testCase.kind,
      requirementId: testCase.requirementId,
      name: testCase.name,
      expectation: testCase.expectation,
    });
    bump('ver_test_case');
  }
  for (const defect of scoped.phase6.defects) {
    await phases.saveDefect(productId, {
      id: defect.id,
      severity: defect.severity,
      rootCause: defect.rootCause,
      status: defect.status,
    });
    bump('ver_defect');
  }
  for (const review of scoped.phase6.reviews) {
    await phases.saveReview(productId, {
      id: review.id,
      kind: review.kind,
      verdict: review.verdict,
      blockingIssues: review.blockingIssues,
    });
    bump('ver_review');
  }

  await phases.saveRelease(productId, {
    id: `${productId}:release`,
    strategy: scoped.phase7.plan.release.strategy,
    rollback: scoped.phase7.plan.release.rollback,
    steps: scoped.phase7.plan.release.steps,
  });
  bump('ops_release');
  for (const check of scoped.phase7.plan.healthChecks) {
    await phases.saveHealthCheck(productId, {
      id: `${productId}:health:${check.name}`,
      kind: check.kind,
      endpoint: check.endpoint,
    });
    bump('ops_health_check');
  }
  for (const runbook of scoped.phase7.plan.runbooks) {
    await phases.saveRunbook(productId, {
      id: runbook.id,
      trigger: runbook.trigger,
      steps: runbook.steps,
    });
    bump('ops_runbook');
  }

  for (const experiment of scoped.phase8.plan.experiments) {
    await phases.saveExperiment(productId, {
      id: experiment.id,
      hypothesis: experiment.hypothesis,
      variantA: experiment.variantA,
      variantB: experiment.variantB,
      metricId: experiment.metricId,
      holdoutPercent: experiment.holdoutPercent,
    });
    bump('growth_experiment');
  }
  const links = scoped.phase8.plan.traceLinks.map((link, index) => ({
    ...link,
    id: stableUuid(
      `${runId}:trace:${link.fromType}:${link.fromId}:${link.toType}:${link.toId}:${link.relation}:${index}`,
    ),
  }));
  await phases.saveTraceLinks(productId, links);
  bump('growth_trace_link', links.length);
  await phases.savePortfolio(productId, {
    id: `${productId}:portfolio`,
    action: scoped.phase8.plan.portfolio.action,
    rationale: scoped.phase8.plan.portfolio.rationale,
  });
  bump('growth_portfolio');

  return { runId, productId, rows };
}

/** Persists a phase result in one transaction, so a failure leaves no half-written product. */
export async function persistMasterResult(
  pool: Pool,
  runId: string,
  result: MasterResult,
): Promise<PhasePersistReport> {
  return withTransaction(pool, (client) => persistMasterResultIn(client, runId, result));
}
