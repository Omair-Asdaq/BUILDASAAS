import { AppError } from './errors.js';

export const FEATURES = ['audit_log', 'sso', 'data_export'] as const;

export type Feature = (typeof FEATURES)[number];

export const LIMITS = ['projects', 'seats'] as const;

export type LimitName = (typeof LIMITS)[number];

export interface Plan {
  id: string;
  name: string;
  features: Feature[];
  limits: Record<LimitName, number>;
}

/** The plans sold today (README, "Plans"). */
const PLANS: readonly Plan[] = [
  { id: 'free', name: 'Free', features: [], limits: { projects: 3, seats: 2 } },
  { id: 'team', name: 'Team', features: ['audit_log'], limits: { projects: 20, seats: 10 } },
  {
    id: 'business',
    name: 'Business',
    features: ['audit_log', 'sso', 'data_export'],
    limits: { projects: 200, seats: 100 },
  },
];

export function isFeature(value: unknown): value is Feature {
  return typeof value === 'string' && (FEATURES as readonly string[]).includes(value);
}

export function isLimitName(value: unknown): value is LimitName {
  return typeof value === 'string' && (LIMITS as readonly string[]).includes(value);
}

const copy = (plan: Plan): Plan => ({ ...plan, features: [...plan.features], limits: { ...plan.limits } });

/** The plan catalog. Sales retires a plan by removing it; workspaces on it keep its id (README, "Plans"). */
export class PlanCatalog {
  private readonly plans = new Map<string, Plan>(PLANS.map((plan) => [plan.id, copy(plan)]));

  /** The plan, or `null` when the catalog does not have it: never sold, or retired. */
  find(id: string): Plan | null {
    const plan = this.plans.get(id);
    return plan === undefined ? null : copy(plan);
  }

  get(id: string): Plan {
    const plan = this.find(id);
    if (plan === null) {
      throw new AppError('not_found', `no plan ${id}`);
    }
    return plan;
  }

  /** Every plan sold, by id. */
  list(): Plan[] {
    return [...this.plans.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map(copy);
  }

  /** Stops selling a plan. Workspaces on it stay on it until they are moved. */
  retire(id: string): void {
    this.get(id);
    this.plans.delete(id);
  }
}
