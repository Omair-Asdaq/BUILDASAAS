import { validateCondition, type Condition } from './conditions.js';
import { FlagError } from './errors.js';
import { BUCKETS } from './hash.js';

export interface Rollout {
  /** Variation to weight, in basis points; the weights add up to 10000. */
  readonly weights: Readonly<Record<string, number>>;
  /** Changing it reshuffles every user; the flag key when absent. */
  readonly salt?: string;
}

/** What a rule or the fallthrough serves: one variation, or a rollout. */
export type Serve = { readonly variation: string } | { readonly rollout: Rollout };

export interface TargetingRule {
  readonly id: string;
  /** Every one must match. */
  readonly conditions: readonly Condition[];
  /** Segment keys: the context must be in every one. */
  readonly segments?: readonly string[];
  readonly serve: Serve;
}

const RULE_ID = /^[a-z0-9][a-z0-9-]*$/;

export function validateServe(serve: Serve, variations: readonly string[]): void {
  if ('variation' in serve) {
    if (!variations.includes(serve.variation)) {
      throw new FlagError('invalid_rule', `'${serve.variation}' is not a variation of this flag`);
    }
    return;
  }
  const entries = Object.entries(serve.rollout.weights);
  for (const [variation, weight] of entries) {
    if (!variations.includes(variation) || !Number.isSafeInteger(weight) || weight < 0) {
      throw new FlagError('invalid_rollout', `a rollout weighs this flag's variations in whole basis points (${variation})`);
    }
  }
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  if (total !== BUCKETS) {
    throw new FlagError('invalid_rollout', `a rollout's weights add up to ${String(BUCKETS)}, not ${String(total)}`);
  }
}

/** Checks rules against the flag's variations and the segments that exist. */
export function validateRules(
  rules: readonly TargetingRule[],
  variations: readonly string[],
  segmentExists: (key: string) => boolean = () => false,
): void {
  const ids = new Set<string>();
  for (const rule of rules) {
    if (!RULE_ID.test(rule.id) || ids.has(rule.id)) {
      throw new FlagError('invalid_rule', `rule ids are unique and look like beta-users, got '${rule.id}'`);
    }
    ids.add(rule.id);
    const segments = rule.segments ?? [];
    if (rule.conditions.length === 0 && segments.length === 0) {
      throw new FlagError('invalid_rule', `rule ${rule.id} has no condition and no segment`);
    }
    for (const condition of rule.conditions) {
      validateCondition(condition);
    }
    for (const key of segments) {
      if (!segmentExists(key)) {
        throw new FlagError('unknown_segment', `rule ${rule.id} names segment '${key}', which does not exist`);
      }
    }
    validateServe(rule.serve, variations);
  }
}

/** The variation a rollout gives a bucket, walking the variations in the flag's order. */
export function pickFromRollout(rollout: Rollout, variations: readonly string[], bucket: number): string {
  let cumulative = 0;
  for (const variation of variations) {
    cumulative += rollout.weights[variation] ?? 0;
    if (bucket < cumulative) {
      return variation;
    }
  }
  return variations[variations.length - 1];
}

/** `on`, or `rollout on 25%, off 75%`. */
export function describeServe(serve: Serve, variations: readonly string[]): string {
  if ('variation' in serve) {
    return serve.variation;
  }
  const { weights } = serve.rollout;
  return `rollout ${variations
    .filter((variation) => (weights[variation] ?? 0) > 0)
    .map((variation) => `${variation} ${String((weights[variation] ?? 0) / 100)}%`)
    .join(', ')}`;
}
