import { SlaError } from './errors.js';

export const PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];
export type TargetKind = 'first_response' | 'resolution';

export interface Policy {
  readonly priority: Priority;
  readonly firstResponseMinutes: number;
  readonly resolutionMinutes: number;
  /** false: the clock runs around the clock rather than in working hours. */
  readonly businessHours: boolean;
}

export const DEFAULT_POLICIES: readonly Policy[] = [
  { priority: 'urgent', firstResponseMinutes: 30, resolutionMinutes: 240, businessHours: false },
  { priority: 'high', firstResponseMinutes: 60, resolutionMinutes: 480, businessHours: true },
  { priority: 'normal', firstResponseMinutes: 240, resolutionMinutes: 1440, businessHours: true },
  { priority: 'low', firstResponseMinutes: 480, resolutionMinutes: 2400, businessHours: true },
];

export function isPriority(value: string): value is Priority {
  return (PRIORITIES as readonly string[]).includes(value);
}

/** The policy of each priority: the defaults, with any given replacing them. */
export class Policies {
  private readonly byPriority = new Map<Priority, Policy>();

  constructor(policies: readonly Policy[] = []) {
    for (const policy of [...DEFAULT_POLICIES, ...policies]) {
      this.set(policy);
    }
  }

  set(policy: Policy): void {
    if (!isPriority(policy.priority)) {
      throw new SlaError('invalid_policy', `'${String(policy.priority)}' is not a priority`);
    }
    const minutes: [string, number][] = [
      ['firstResponseMinutes', policy.firstResponseMinutes],
      ['resolutionMinutes', policy.resolutionMinutes],
    ];
    for (const [name, value] of minutes) {
      if (!Number.isInteger(value) || value < 1) {
        throw new SlaError('invalid_policy', `${policy.priority}: ${name} must be a whole number of minutes, at least 1`);
      }
    }
    if (policy.firstResponseMinutes > policy.resolutionMinutes) {
      throw new SlaError('invalid_policy', `${policy.priority}: the first response cannot be due after the resolution`);
    }
    this.byPriority.set(policy.priority, policy);
  }

  get(priority: Priority): Policy {
    const policy = this.byPriority.get(priority);
    if (policy === undefined) {
      throw new SlaError('invalid_policy', `there is no policy for ${priority}`);
    }
    return policy;
  }

  list(): Policy[] {
    return PRIORITIES.map((priority) => this.get(priority));
  }
}
