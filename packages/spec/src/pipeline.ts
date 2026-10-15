import type { Concept } from '@buildasaas/concepts';

import { validateBilling } from './billing.js';
import { detectConflicts } from './conflicts.js';
import type {
  AnalyticsEvent,
  EdgeCase,
  Job,
  Journey,
  Persona,
  Phase3Result,
  PricingPlan,
  ProductSpec,
  Requirement,
  Rule,
  SuccessMetric,
  WorkflowDef,
} from './types.js';

/**
 * The analytics catalogue is authored from the product's flows, independently of the metric list.
 * Deriving events from `metrics` made `metricsHaveEvents` a restatement of how `metrics` was
 * built; an event now declares which *named* metrics it actually emits, so the gate measures the
 * coupling between two artifacts instead of the generator's own shape (ROADMAP 3.x).
 */
const EVENT_CATALOGUE: { id: string; name: string; metricNames: string[] }[] = [
  { id: 'signup', name: 'user signed up', metricNames: ['activation'] },
  { id: 'data-source-connected', name: 'data source connected', metricNames: ['activation'] },
  { id: 'first-export', name: 'first export completed', metricNames: ['activation', 'retention'] },
  { id: 'export-run', name: 'export run', metricNames: ['retention'] },
  { id: 'subscription-started', name: 'subscription started', metricNames: ['conversion', 'revenue'] },
  { id: 'subscription-cancelled', name: 'subscription cancelled', metricNames: ['churn'] },
];

/**
 * Every success metric must be emitted by at least one event. `metrics.length > 0` keeps the check
 * honest on an empty product: `every` over no metrics would otherwise be vacuously true.
 */
export function metricsHaveEvents(
  metrics: readonly SuccessMetric[],
  events: readonly AnalyticsEvent[],
): boolean {
  return (
    metrics.length > 0 &&
    metrics.every((metric) => events.some((event) => event.metricIds.includes(metric.id)))
  );
}

/**
 * Phase 3 pipeline: turns a selected concept into a coherent PRD (ROADMAP 3.1–3.12). Generation
 * is deterministic so the artifact and its gate are reproducible.
 */
export class SpecPipeline {
  run(concept: Concept): Phase3Result {
    const productId = concept.id;
    const personas = this.personas(concept, productId);
    const jobs = personas.map((persona, index) => this.job(productId, persona, index));
    const journeys = personas.map((persona, index) => this.journey(productId, persona, index));
    const workflows = this.workflows(productId);
    const rules = this.rules(productId);
    const edgeCases = this.edgeCases(productId);
    const requirements = this.requirements(concept, productId);
    const metrics = this.metrics(productId);
    const analyticsEvents = this.analyticsEvents(productId, metrics);
    const pricing = this.pricing();

    const spec: ProductSpec = {
      productId,
      title: concept.title,
      personas,
      jobs,
      journeys,
      workflows,
      rules,
      edgeCases,
      requirements,
      metrics,
      analyticsEvents,
      pricing,
      onboarding: ['connect data source', 'run first export', 'invite teammate'],
      retentionLoops: ['weekly digest email', 'monthly usage report'],
      supportProcesses: ['email support with 1 business-day SLA', 'in-app help center'],
      growthLoops: ['referral credit', 'public template gallery'],
    };

    const conflicts = detectConflicts(requirements);
    const gate = {
      requirementsTestable: requirements.every((requirement) => requirement.acceptanceCriteria.length > 0),
      // Real coupling: `detectConflicts` is an independent checker over the generated requirement
      // set. The non-empty guard only removes the vacuous case where there is nothing to check.
      noUnresolvedConflicts: requirements.length > 0 && conflicts.length === 0,
      metricsHaveEvents: metricsHaveEvents(metrics, analyticsEvents),
      billingComplete: validateBilling().complete,
    };

    return { spec, conflicts, gate };
  }

  private personas(concept: Concept, productId: string): Persona[] {
    return [
      {
        id: `${productId}:persona-1`,
        role: concept.user,
        goals: [`automate ${concept.title}`],
        constraints: ['limited tooling budget', 'small team'],
        triggers: ['monthly close', 'reporting deadline'],
      },
      {
        id: `${productId}:persona-2`,
        role: 'finance manager',
        goals: ['accurate numbers without manual work'],
        constraints: ['compliance requirements'],
        triggers: ['audit', 'quarter end'],
      },
    ];
  }

  private job(productId: string, persona: Persona, index: number): Job {
    return {
      id: `${productId}:job-${index + 1}`,
      personaId: persona.id,
      when: persona.triggers[0] ?? 'each cycle',
      iWant: persona.goals[0] ?? 'to save time',
      soICan: 'close the period on time',
      successMetric: 'hours saved per cycle',
    };
  }

  private journey(productId: string, persona: Persona, index: number): Journey {
    return {
      id: `${productId}:journey-${index + 1}`,
      personaId: persona.id,
      name: `${persona.role} onboarding`,
      steps: [
        { name: 'sign up', emotion: 'neutral', friction: 'none' },
        { name: 'connect data', emotion: 'negative', friction: 'credential setup' },
        { name: 'first export', emotion: 'positive', friction: 'none' },
      ],
    };
  }

  private workflows(productId: string): WorkflowDef[] {
    return [
      {
        id: `${productId}:workflow-1`,
        name: 'export approval',
        roles: [
          { role: 'operator', permissions: ['create_export', 'view_export'] },
          { role: 'approver', permissions: ['approve_export', 'view_export'] },
        ],
      },
    ];
  }

  private rules(productId: string): Rule[] {
    return [
      { id: `${productId}:rule-1`, statement: 'exports are idempotent per request id' },
      { id: `${productId}:rule-2`, statement: 'a past-due account cannot start new exports' },
    ];
  }

  private edgeCases(productId: string): EdgeCase[] {
    return [
      { id: `${productId}:edge-1`, scenario: 'duplicate export request', expected: 'dedupe, return existing result' },
      { id: `${productId}:edge-2`, scenario: 'data source unavailable', expected: 'retry with backoff, surface status' },
    ];
  }

  private requirements(concept: Concept, productId: string): Requirement[] {
    return [
      {
        id: `${productId}:req-1`,
        kind: 'functional',
        statement: `users can run a scheduled ${concept.title} export`,
        priority: 'must',
        acceptanceCriteria: ['a schedule can be created', 'an export runs and is retrievable'],
      },
      {
        id: `${productId}:req-2`,
        kind: 'functional',
        statement: 'exports are idempotent per request id',
        priority: 'must',
        acceptanceCriteria: ['repeated request with same id returns the same artifact'],
      },
      {
        id: `${productId}:req-3`,
        kind: 'functional',
        statement: 'users receive a failure notification when an export fails',
        priority: 'should',
        acceptanceCriteria: ['a failed export produces one notification'],
      },
      {
        id: `${productId}:nfr-1`,
        kind: 'nonfunctional',
        statement: 'p95 export request latency under 300ms',
        priority: 'must',
        acceptanceCriteria: ['load test p95 < 300ms at expected peak'],
      },
      {
        id: `${productId}:nfr-2`,
        kind: 'nonfunctional',
        statement: 'monthly availability of 99.9%',
        priority: 'must',
        acceptanceCriteria: ['SLO dashboard shows >= 99.9% over 30 days'],
      },
      {
        id: `${productId}:nfr-3`,
        kind: 'nonfunctional',
        statement: 'meets WCAG 2.2 AA for the core flow',
        priority: 'should',
        acceptanceCriteria: ['automated a11y scan reports zero violations'],
      },
    ];
  }

  private metrics(productId: string): SuccessMetric[] {
    const names: { name: string; target: number }[] = [
      { name: 'activation', target: 0.4 },
      { name: 'retention', target: 0.6 },
      { name: 'conversion', target: 0.05 },
      { name: 'revenue', target: 10_000 },
      { name: 'churn', target: 0.03 },
    ];
    return names.map((entry) => ({
      id: `${productId}:metric-${entry.name}`,
      name: entry.name,
      target: entry.target,
      source: 'product analytics',
    }));
  }

  private analyticsEvents(
    productId: string,
    metrics: readonly SuccessMetric[],
  ): AnalyticsEvent[] {
    const metricIdByName = new Map(metrics.map((metric) => [metric.name, metric.id]));
    return EVENT_CATALOGUE.map((entry) => ({
      id: `${productId}:event-${entry.id}`,
      name: entry.name,
      // Only the metrics this event actually emits: a catalogue entry naming a metric the product
      // does not track contributes no id, which is exactly what the coupling gate should see.
      metricIds: entry.metricNames.flatMap((name) => {
        const metricId = metricIdByName.get(name);
        return metricId === undefined ? [] : [metricId];
      }),
    }));
  }

  private pricing(): PricingPlan {
    return {
      tiers: [
        { id: 'tier-free', name: 'Free', priceUsdMonthly: 0, features: ['1 export / month'] },
        { id: 'tier-pro', name: 'Pro', priceUsdMonthly: 29, features: ['scheduled exports', 'email support'] },
        { id: 'tier-scale', name: 'Scale', priceUsdMonthly: 199, features: ['SSO', 'priority support'] },
      ],
    };
  }
}
