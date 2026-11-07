import type { Queryable } from './queryable.js';
import type {
  Job,
  Journey,
  Persona,
  PricingPlan,
  Requirement,
  SuccessMetric,
} from '@buildasaas/spec';

/** Persists Phase 3 PRD artifacts (`docs/DATA-MODEL.md` §4). */
export class PostgresSpecStore {
  constructor(private readonly pool: Queryable) {}

  async savePersona(persona: Persona, productId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO persona (id, product_id, role, goals, constraints, triggers)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role`,
      [persona.id, productId, persona.role, JSON.stringify(persona.goals), JSON.stringify(persona.constraints), JSON.stringify(persona.triggers)],
    );
  }

  async saveJob(job: Job): Promise<void> {
    await this.pool.query(
      `INSERT INTO job (id, persona_id, when_context, i_want, so_i_can, success_metric)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO NOTHING`,
      [job.id, job.personaId, job.when, job.iWant, job.soICan, job.successMetric],
    );
  }

  async saveJourney(journey: Journey): Promise<void> {
    await this.pool.query(
      `INSERT INTO journey (id, persona_id, name, steps) VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO UPDATE SET steps = EXCLUDED.steps`,
      [journey.id, journey.personaId, journey.name, JSON.stringify(journey.steps)],
    );
  }

  async saveRequirement(requirement: Requirement, productId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO requirement (id, product_id, kind, statement, priority, acceptance_criteria)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET statement = EXCLUDED.statement, priority = EXCLUDED.priority`,
      [requirement.id, productId, requirement.kind, requirement.statement, requirement.priority, JSON.stringify(requirement.acceptanceCriteria)],
    );
  }

  async saveMetric(metric: SuccessMetric, productId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO metric (id, product_id, name, target, source) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET target = EXCLUDED.target`,
      [metric.id, productId, metric.name, metric.target, metric.source],
    );
  }

  async savePricingPlan(productId: string, plan: PricingPlan): Promise<void> {
    await this.pool.query(
      `INSERT INTO pricing_plan (id, product_id, tiers) VALUES ($1,$2,$3)
       ON CONFLICT (id) DO UPDATE SET tiers = EXCLUDED.tiers`,
      [`${productId}:pricing`, productId, JSON.stringify(plan.tiers)],
    );
  }

  async listRequirements(productId: string): Promise<Requirement[]> {
    const result = await this.pool.query<{
      id: string;
      kind: Requirement['kind'];
      statement: string;
      priority: Requirement['priority'];
      acceptance_criteria: string[];
    }>(
      `SELECT id, kind, statement, priority, acceptance_criteria
       FROM requirement WHERE product_id = $1 ORDER BY id`,
      [productId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      statement: row.statement,
      priority: row.priority,
      acceptanceCriteria: row.acceptance_criteria,
    }));
  }
}
