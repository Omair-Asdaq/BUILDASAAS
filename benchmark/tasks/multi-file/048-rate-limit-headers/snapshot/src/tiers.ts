import { GatewayError } from './errors.js';

export type Tier = 'free' | 'pro' | 'enterprise';

export interface TierPolicy {
  /** The rate limit: requests per minute. */
  readonly requestsPerMinute: number;
  /** How long a cached response stays fresh, in milliseconds. */
  readonly cacheTtlMs: number;
}

export const TIERS: Readonly<Record<Tier, TierPolicy>> = {
  free: { requestsPerMinute: 60, cacheTtlMs: 30_000 },
  pro: { requestsPerMinute: 600, cacheTtlMs: 10_000 },
  enterprise: { requestsPerMinute: 6_000, cacheTtlMs: 5_000 },
};

export function isTier(value: string): value is Tier {
  return value === 'free' || value === 'pro' || value === 'enterprise';
}

export function policyFor(tier: string): TierPolicy {
  if (!isTier(tier)) {
    throw new GatewayError('invalid_tier', `'${tier}' is not a tier`);
  }
  return TIERS[tier];
}
