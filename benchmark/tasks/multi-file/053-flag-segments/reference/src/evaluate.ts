import { matches } from './conditions.js';
import type { EvaluationContext } from './context.js';
import type { Environment, Flag } from './flags.js';
import { bucketOf } from './hash.js';
import { pickFromRollout, type Serve, type TargetingRule } from './rules.js';
import { isMember, type Segment } from './segments.js';

export type ReasonKind = 'off' | 'target' | 'rule' | 'fallthrough';

export interface Reason {
  readonly kind: ReasonKind;
  /** The rule that matched, for `rule`. */
  readonly ruleId?: string;
  /** The user's bucket, when a rollout decided. */
  readonly bucket?: number;
}

export interface Evaluation {
  readonly flagKey: string;
  readonly variation: string;
  readonly reason: Reason;
}

/** Finds a segment by key; undefined for one that does not exist. */
export type SegmentLookup = (key: string) => Segment | undefined;

function serve(flag: Flag, how: Serve, context: EvaluationContext, reason: Reason): Evaluation {
  if ('variation' in how) {
    return { flagKey: flag.key, variation: how.variation, reason };
  }
  const bucket = bucketOf(how.rollout.salt ?? flag.key, context.key);
  return { flagKey: flag.key, variation: pickFromRollout(how.rollout, flag.variations, bucket), reason: { ...reason, bucket } };
}

function ruleMatches(rule: TargetingRule, context: EvaluationContext, segmentOf: SegmentLookup): boolean {
  const inSegments = (rule.segments ?? []).every((key) => {
    const segment = segmentOf(key);
    return segment !== undefined && isMember(segment, context);
  });
  return inSegments && rule.conditions.every((condition) => matches(condition, context));
}

/** Off, then targets, then the first matching rule, then the fallthrough. */
export function evaluate(
  flag: Flag,
  environment: Environment,
  context: EvaluationContext,
  segmentOf: SegmentLookup = () => undefined,
): Evaluation {
  const config = flag.environments[environment];
  if (!config.enabled) {
    return { flagKey: flag.key, variation: flag.offVariation, reason: { kind: 'off' } };
  }
  for (const variation of flag.variations) {
    if ((config.targets[variation] ?? []).includes(context.key)) {
      return { flagKey: flag.key, variation, reason: { kind: 'target' } };
    }
  }
  for (const rule of config.rules) {
    if (ruleMatches(rule, context, segmentOf)) {
      return serve(flag, rule.serve, context, { kind: 'rule', ruleId: rule.id });
    }
  }
  return serve(flag, config.fallthrough, context, { kind: 'fallthrough' });
}
