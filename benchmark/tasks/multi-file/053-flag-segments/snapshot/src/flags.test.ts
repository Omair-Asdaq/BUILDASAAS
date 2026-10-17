import { describe, expect, it } from 'vitest';

import { matches, validateCondition, type Condition } from './conditions.js';
import type { EvaluationContext } from './context.js';
import { FlagError } from './errors.js';
import { bucketOf, fnv1a } from './hash.js';
import { FlagService } from './service.js';

const T0 = Date.UTC(2026, 2, 14, 9);
const KEY = 'checkout-v2';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof FlagError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a FlagError');
}

function setup(): FlagService {
  const service = new FlagService({ clock: { now: () => T0 } });
  service.createFlag('ana', KEY, { variations: ['on', 'off'], offVariation: 'off' });
  return service;
}

/** Production on, falling through to off, with two rules and one target. */
function targeted(): FlagService {
  const service = setup();
  service.setEnabled('ana', KEY, 'production', true);
  service.setFallthrough('ana', KEY, 'production', { variation: 'off' });
  service.setRules('ana', KEY, 'production', [
    { id: 'staff', conditions: [{ attribute: 'email', op: 'ends_with', value: '@acme.com' }], serve: { variation: 'on' } },
    { id: 'pro', conditions: [{ attribute: 'plan', op: 'eq', value: 'pro' }], serve: { variation: 'off' } },
  ]);
  service.setTargets('ana', KEY, 'production', { on: ['u7'] });
  return service;
}

describe('hashing', () => {
  it('puts users in stable buckets', () => {
    expect([fnv1a(''), fnv1a('a')]).toEqual([0x811c9dc5, 0xe40c292c]);
    expect(bucketOf(KEY, 'u1')).toBe(fnv1a(`${KEY}:u1`) % 10_000);
    expect(bucketOf(KEY, 'u1')).toBe(bucketOf(KEY, 'u1'));
    expect(bucketOf('other-salt', 'u1')).not.toBe(bucketOf(KEY, 'u1'));
  });
});

describe('conditions', () => {
  it('match on attributes and the user key', () => {
    const context: EvaluationContext = { key: 'u1', attributes: { plan: 'pro', seats: 12, email: 'kim@acme.com', beta: true } };
    const check = (attribute: string, op: Condition['op'], value: Condition['value']): boolean =>
      matches({ attribute, op, value }, context);
    expect([check('plan', 'eq', 'pro'), check('beta', 'eq', true), check('plan', 'neq', 'pro')]).toEqual([true, true, false]);
    expect([check('country', 'neq', 'NL'), check('country', 'eq', 'NL')]).toEqual([true, false]);
    expect([check('plan', 'in', ['pro', 'team']), check('country', 'in', ['NL']), check('country', 'not_in', ['NL'])]).toEqual([
      true,
      false,
      true,
    ]);
    expect([check('seats', 'gt', 10), check('seats', 'lt', 10), check('plan', 'gt', 1)]).toEqual([true, false, false]);
    expect([check('email', 'ends_with', '@acme.com'), check('email', 'contains', 'kim'), check('key', 'eq', 'u1')]).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('refuse a condition that cannot be checked', () => {
    const bad: Condition[] = [
      { attribute: '1plan', op: 'eq', value: 'pro' },
      { attribute: 'plan', op: 'like' as Condition['op'], value: 'pro' },
      { attribute: 'plan', op: 'in', value: 'pro' },
      { attribute: 'plan', op: 'eq', value: ['pro'] },
      { attribute: 'seats', op: 'gt', value: '10' },
      { attribute: 'email', op: 'ends_with', value: 3 },
    ];
    for (const condition of bad) {
      expect(refusal(() => validateCondition(condition))).toBe('invalid_rule');
    }
  });
});

describe('flags', () => {
  it('are created with valid keys and variations', () => {
    const service = setup();
    expect(service.flag(KEY)).toMatchObject({ key: KEY, variations: ['on', 'off'], offVariation: 'off', version: 1 });
    expect(refusal(() => service.createFlag('ana', KEY, { variations: ['on', 'off'], offVariation: 'off' }))).toBe(
      'duplicate_flag',
    );
    expect(refusal(() => service.createFlag('ana', 'Checkout', { variations: ['on', 'off'], offVariation: 'off' }))).toBe(
      'invalid_key',
    );
    expect(refusal(() => service.createFlag('ana', 'single', { variations: ['on'], offVariation: 'on' }))).toBe(
      'invalid_variations',
    );
    expect(refusal(() => service.createFlag('ana', 'stray', { variations: ['a', 'b'], offVariation: 'c' }))).toBe(
      'invalid_variations',
    );
    expect(refusal(() => service.flag('nope'))).toBe('unknown_flag');
  });

  it('serve the off variation, then targets, then the first matching rule, then the fallthrough', () => {
    const service = setup();
    expect(service.evaluate(KEY, 'production', { key: 'u1' })).toEqual({
      flagKey: KEY,
      variation: 'off',
      reason: { kind: 'off' },
    });
    service.setEnabled('ana', KEY, 'production', true);
    expect(service.evaluate(KEY, 'production', { key: 'u1' })).toMatchObject({ variation: 'on', reason: { kind: 'fallthrough' } });
    const live = targeted();
    const reasonOf = (context: EvaluationContext): unknown => {
      const evaluation = live.evaluate(KEY, 'production', context);
      return [evaluation.variation, evaluation.reason];
    };
    expect(reasonOf({ key: 'u7', attributes: { plan: 'pro' } })).toEqual(['on', { kind: 'target' }]);
    expect(reasonOf({ key: 'u2', attributes: { email: 'x@acme.com', plan: 'pro' } })).toEqual(['on', { kind: 'rule', ruleId: 'staff' }]);
    expect(reasonOf({ key: 'u3', attributes: { plan: 'pro' } })).toEqual(['off', { kind: 'rule', ruleId: 'pro' }]);
    expect(reasonOf({ key: 'u4' })).toEqual(['off', { kind: 'fallthrough' }]);
    expect(live.variation(KEY, 'staging', { key: 'u7' })).toBe('off');
    expect(refusal(() => live.variation(KEY, 'qa', { key: 'u1' }))).toBe('unknown_environment');
  });

  it('refuse targets, rules and rollouts that do not fit the flag', () => {
    const service = setup();
    const set = (rules: unknown[]): unknown => service.setRules('ana', KEY, 'production', rules as never);
    const rule = { id: 'pro', conditions: [{ attribute: 'plan', op: 'eq', value: 'pro' }], serve: { variation: 'on' } };
    expect(refusal(() => set([rule, rule]))).toBe('invalid_rule');
    expect(refusal(() => set([{ ...rule, conditions: [] }]))).toBe('invalid_rule');
    expect(refusal(() => set([{ ...rule, serve: { variation: 'maybe' } }]))).toBe('invalid_rule');
    expect(refusal(() => set([{ ...rule, serve: { rollout: { weights: { on: 5000, off: 4000 } } } }]))).toBe('invalid_rollout');
    expect(refusal(() => set([{ ...rule, serve: { rollout: { weights: { on: 12_000, off: -2000 } } } }]))).toBe(
      'invalid_rollout',
    );
    expect(refusal(() => service.setTargets('ana', KEY, 'production', { maybe: ['u1'] }))).toBe('invalid_rule');
    expect(refusal(() => service.setTargets('ana', KEY, 'production', { on: ['u1'], off: ['u1'] }))).toBe('invalid_rule');
    expect(service.flag(KEY).version).toBe(1);
  });

  it('roll out by bucket, in the order of the variations', () => {
    const service = setup();
    service.setEnabled('ana', KEY, 'production', true);
    service.setFallthrough('ana', KEY, 'production', { rollout: { weights: { on: 2500, off: 7500 } } });
    let on = 0;
    for (let i = 0; i < 200; i += 1) {
      const evaluation = service.evaluate(KEY, 'production', { key: `u${String(i)}` });
      const bucket = bucketOf(KEY, `u${String(i)}`);
      expect(evaluation).toMatchObject({ variation: bucket < 2500 ? 'on' : 'off', reason: { kind: 'fallthrough', bucket } });
      on += evaluation.variation === 'on' ? 1 : 0;
    }
    expect(on).toBeGreaterThan(30);
    expect(on).toBeLessThan(70);
  });
});

describe('explanations', () => {
  it('say why a user gets a variation', () => {
    const service = targeted();
    const why = (context: EvaluationContext, environment = 'production'): string => service.explain(KEY, environment, context);
    expect(why({ key: 'u7' })).toBe('on: the user is targeted');
    expect(why({ key: 'u2', attributes: { email: 'x@acme.com' } })).toBe('on: rule staff matched (email ends_with @acme.com)');
    expect(why({ key: 'u4' })).toBe('off: no rule matched');
    expect(why({ key: 'u4' }, 'staging')).toBe('off: the flag is off in staging');
    service.setFallthrough('ana', KEY, 'production', { rollout: { weights: { on: 2500, off: 7500 } } });
    expect(why({ key: 'u4' })).toBe(`off: no rule matched, bucket ${String(bucketOf(KEY, 'u4'))}`);
  });
});

describe('the cache', () => {
  it('serves a remembered evaluation until the flag changes', () => {
    const service = targeted();
    const context = { key: 'u1', attributes: { plan: 'pro', seats: 3 } };
    service.evaluate(KEY, 'production', context);
    service.evaluate(KEY, 'production', { key: 'u1', attributes: { seats: 3, plan: 'pro' } });
    expect(service.cacheStats()).toEqual({ hits: 1, misses: 1, size: 1 });
    service.setRules('ana', KEY, 'production', []);
    expect(service.evaluate(KEY, 'production', context).reason).toEqual({ kind: 'fallthrough' });
    expect(service.cacheStats()).toMatchObject({ hits: 1, misses: 2 });
  });
});

describe('the audit log', () => {
  it('records who changed what', () => {
    const service = setup();
    service.setEnabled('ana', KEY, 'production', true);
    service.setRules('ben', KEY, 'production', [
      { id: 'pro', conditions: [{ attribute: 'plan', op: 'eq', value: 'pro' }], serve: { variation: 'on' } },
    ]);
    service.setFallthrough('ben', KEY, 'production', { rollout: { weights: { on: 2500, off: 7500 } } });
    service.setTargets('cy', KEY, 'staging', { on: ['u7'], off: [] });
    expect(service.audit.render().split('\n')).toEqual([
      '2026-03-14T09:00:00.000Z  ana  flag_created  checkout-v2  on, off',
      '2026-03-14T09:00:00.000Z  ana  flag_toggled  checkout-v2  production: on',
      '2026-03-14T09:00:00.000Z  ben  rules_changed  checkout-v2  production: 1 rules',
      '2026-03-14T09:00:00.000Z  ben  fallthrough_changed  checkout-v2  production: rollout on 25%, off 75%',
      '2026-03-14T09:00:00.000Z  cy  targets_changed  checkout-v2  staging: on 1, off 0',
    ]);
    expect(service.flag(KEY).version).toBe(5);
  });
});

describe('export and import', () => {
  it('carry every flag over, and refuse a document that is not valid', () => {
    const source = targeted();
    source.createFlag('ana', 'new-nav', { variations: ['a', 'b', 'c'], offVariation: 'a' });
    const text = source.exportConfig();
    expect((JSON.parse(text) as { flags: { key: string }[] }).flags.map((flag) => flag.key)).toEqual([KEY, 'new-nav']);
    const target = new FlagService({ clock: { now: () => T0 } });
    target.importConfig('ben', text);
    expect(target.flags()).toEqual(source.flags());
    expect(target.variation(KEY, 'production', { key: 'u2', attributes: { email: 'x@acme.com' } })).toBe('on');
    const flags = (JSON.parse(text) as { flags: unknown[] }).flags;
    const broken = JSON.stringify({
      version: 1,
      flags: [{ ...(flags[0] as object), variations: ['on'] }],
    });
    for (const [document, code] of [
      ['not json', 'invalid_config'],
      ['{"version":2,"flags":[]}', 'invalid_config'],
      [JSON.stringify({ version: 1, flags: [flags[0], flags[0]] }), 'invalid_config'],
      [broken, 'invalid_variations'],
    ]) {
      expect(refusal(() => target.importConfig('ben', document ?? ''))).toBe(code);
    }
    expect(target.flags()).toEqual(source.flags());
    expect(target.audit.list('*').map((entry) => entry.detail)).toEqual(['2 flags']);
  });
});
