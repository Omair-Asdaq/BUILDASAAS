// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import type { EvaluationContext } from '../snapshot/src/context.js';
import { FlagError } from '../snapshot/src/errors.js';
import { FlagService } from '../snapshot/src/service.js';

const T0 = Date.UTC(2026, 2, 14, 9);
const KEY = 'checkout-v2';

interface SegmentShape {
  key: string;
  description: string;
  conditions: unknown[];
  included: string[];
  excluded: string[];
  version: number;
}

type Segmented = Omit<FlagService, 'setRules'> & {
  setRules(actor: string, key: string, environment: string, rules: readonly unknown[]): unknown;
  createSegment(actor: string, key: string, definition: Record<string, unknown>): unknown;
  updateSegment(actor: string, key: string, change: Record<string, unknown>): unknown;
  deleteSegment(actor: string, key: string): unknown;
  segment(key: string): SegmentShape;
  segments(): SegmentShape[];
};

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

function setup(): Segmented {
  const service = new FlagService({ clock: { now: () => T0 } }) as unknown as Segmented;
  service.createFlag('ana', KEY, { variations: ['on', 'off'], offVariation: 'off' });
  service.setEnabled('ana', KEY, 'production', true);
  service.setFallthrough('ana', KEY, 'production', { variation: 'off' });
  return service;
}

const user = (key: string, attributes: Record<string, string | number | boolean> = {}): EvaluationContext => ({ key, attributes });
const PLAN_PRO = { attribute: 'plan', op: 'in', value: ['pro', 'enterprise'] };

function segmentRule(id: string, segments: string[], conditions: unknown[] = []): unknown {
  return { id, conditions, segments, serve: { variation: 'on' } };
}

describe('segments in rules', () => {
  it('let a rule target an audience defined once', () => {
    const service = setup();
    service.createSegment('ana', 'beta-testers', {
      description: 'Opted into betas',
      conditions: [{ attribute: 'beta', op: 'eq', value: true }],
    });
    service.setRules('ana', KEY, 'production', [segmentRule('beta', ['beta-testers'])]);
    expect(service.variation(KEY, 'production', user('u1', { beta: true }))).toBe('on');
    expect(service.variation(KEY, 'production', user('u2', { beta: false }))).toBe('off');
    expect(service.variation(KEY, 'production', user('u3'))).toBe('off');
    expect(service.evaluate(KEY, 'production', user('u1', { beta: true })).reason).toEqual({ kind: 'rule', ruleId: 'beta' });
    expect(service.segment('beta-testers')).toEqual({
      key: 'beta-testers',
      description: 'Opted into betas',
      conditions: [{ attribute: 'beta', op: 'eq', value: true }],
      included: [],
      excluded: [],
      version: 1,
    });
  });

  it('count included users in, excluded users out, and everyone else by the conditions', () => {
    const service = setup();
    service.createSegment('ana', 'pilot', { conditions: [PLAN_PRO], included: ['vip-1'], excluded: ['pro-banned', 'vip-1'] });
    service.createSegment('ana', 'staff', { included: ['s1'] });
    service.setRules('ana', KEY, 'production', [segmentRule('pilot', ['pilot']), segmentRule('staff', ['staff'])]);
    const variation = (context: EvaluationContext): string => service.variation(KEY, 'production', context);
    expect(variation(user('vip-1', { plan: 'free' }))).toBe('on');
    expect(variation(user('pro-banned', { plan: 'pro' }))).toBe('off');
    expect(variation(user('p1', { plan: 'enterprise' }))).toBe('on');
    expect(variation(user('p2', { plan: 'free' }))).toBe('off');
    expect(variation(user('s1'))).toBe('on');
    expect(variation(user('s2'))).toBe('off');
  });

  it('need the context in every segment the rule names, and every condition met', () => {
    const service = setup();
    service.createSegment('ana', 'pilot', { conditions: [PLAN_PRO] });
    service.createSegment('ana', 'eu', { conditions: [{ attribute: 'country', op: 'in', value: ['NL', 'DE', 'FR'] }] });
    service.setRules('ana', KEY, 'production', [
      segmentRule('eu-pilot', ['pilot', 'eu'], [{ attribute: 'version', op: 'gt', value: 3 }]),
    ]);
    const variation = (attributes: Record<string, string | number>): string =>
      service.variation(KEY, 'production', user('u1', attributes));
    expect(variation({ plan: 'pro', country: 'NL', version: 4 })).toBe('on');
    expect(variation({ plan: 'pro', country: 'NL', version: 3 })).toBe('off');
    expect(variation({ plan: 'pro', country: 'US', version: 4 })).toBe('off');
    expect(variation({ plan: 'free', country: 'NL', version: 4 })).toBe('off');
    expect(service.explain(KEY, 'production', user('u1', { plan: 'pro', country: 'NL', version: 4 }))).toBe(
      'on: rule eu-pilot matched (in segment pilot; in segment eu; version gt 3)',
    );
  });

  it('apply a change to a segment from the next evaluation', () => {
    const service = setup();
    service.createSegment('ana', 'pilot', { conditions: [{ attribute: 'plan', op: 'in', value: ['pro'] }] });
    service.setRules('ana', KEY, 'production', [segmentRule('pilot', ['pilot'])]);
    const context = user('u1', { plan: 'team' });
    expect(service.variation(KEY, 'production', context)).toBe('off');
    expect(service.variation(KEY, 'production', context)).toBe('off');
    service.updateSegment('ana', 'pilot', { conditions: [{ attribute: 'plan', op: 'in', value: ['pro', 'team'] }] });
    expect(service.variation(KEY, 'production', context)).toBe('on');
    service.updateSegment('ana', 'pilot', { excluded: ['u1'] });
    expect(service.variation(KEY, 'production', context)).toBe('off');
    expect(service.segment('pilot')).toMatchObject({
      conditions: [{ attribute: 'plan', op: 'in', value: ['pro', 'team'] }],
      included: [],
      excluded: ['u1'],
      version: 3,
    });
  });
});

describe('refusals', () => {
  it('keep segments and rules valid, changing nothing', () => {
    const service = setup();
    expect(refusal(() => service.createSegment('ana', 'Bad Key', {}))).toBe('invalid_key');
    service.createSegment('ana', 'pilot', { included: ['u1'] });
    expect(refusal(() => service.createSegment('ana', 'pilot', {}))).toBe('duplicate_segment');
    expect(refusal(() => service.createSegment('ana', 'odd', { conditions: [{ attribute: 'plan', op: 'in', value: 'pro' }] }))).toBe(
      'invalid_rule',
    );
    expect(refusal(() => service.updateSegment('ana', 'pilot', { conditions: [{ attribute: 'seats', op: 'gt', value: 'x' }] }))).toBe(
      'invalid_rule',
    );
    expect(refusal(() => service.updateSegment('ana', 'nope', {}))).toBe('unknown_segment');
    expect(refusal(() => service.segment('nope'))).toBe('unknown_segment');
    expect(refusal(() => service.setRules('ana', KEY, 'production', [segmentRule('r', ['nope'])]))).toBe('unknown_segment');
    expect(refusal(() => service.setRules('ana', KEY, 'production', [segmentRule('r', [])]))).toBe('invalid_rule');
    expect(service.flag(KEY).environments.production.rules).toEqual([]);
    expect(service.segments().map((segment) => [segment.key, segment.version])).toEqual([['pilot', 1]]);
  });

  it('do not delete a segment that a rule names, in any flag or environment', () => {
    const service = setup();
    service.createFlag('ana', 'new-nav', { variations: ['on', 'off'], offVariation: 'off' });
    service.createSegment('ana', 'pilot', { included: ['u1'] });
    service.setRules('ana', 'new-nav', 'staging', [segmentRule('pilot', ['pilot'])]);
    expect(refusal(() => service.deleteSegment('ana', 'pilot'))).toBe('segment_in_use');
    expect(service.segment('pilot').key).toBe('pilot');
    service.setRules('ana', 'new-nav', 'staging', []);
    service.deleteSegment('ana', 'pilot');
    expect(refusal(() => service.segment('pilot'))).toBe('unknown_segment');
    expect(refusal(() => service.deleteSegment('ana', 'pilot'))).toBe('unknown_segment');
    expect(service.segments()).toEqual([]);
  });
});

describe('the audit log', () => {
  it('records segment changes with who made them', () => {
    const service = setup();
    service.createSegment('ana', 'pilot', { included: ['u1'] });
    service.updateSegment('ben', 'pilot', { included: ['u9'] });
    service.deleteSegment('cy', 'pilot');
    expect(service.audit.list('pilot').map((entry) => [entry.actor, entry.action])).toEqual([
      ['ana', 'segment_created'],
      ['ben', 'segment_updated'],
      ['cy', 'segment_deleted'],
    ]);
  });
});

describe('export and import', () => {
  it('carry segments, and refuse a rule naming a segment the document lacks', () => {
    const source = setup();
    source.createSegment('ana', 'pilot', { conditions: [PLAN_PRO], included: ['vip'] });
    source.createSegment('ana', 'eu', { conditions: [{ attribute: 'country', op: 'in', value: ['NL'] }] });
    source.setRules('ana', KEY, 'production', [segmentRule('pilot', ['pilot'])]);
    const text = source.exportConfig();
    const parsed = JSON.parse(text) as { version: number; flags: unknown[]; segments: { key: string }[] };
    expect(parsed.segments.map((segment) => segment.key)).toEqual(['eu', 'pilot']);
    const target = new FlagService({ clock: { now: () => T0 } }) as unknown as Segmented;
    target.importConfig('ben', text);
    expect(target.segment('pilot')).toMatchObject({ conditions: [PLAN_PRO], included: ['vip'], excluded: [] });
    expect(target.variation(KEY, 'production', user('vip'))).toBe('on');
    expect(target.variation(KEY, 'production', user('x', { plan: 'pro' }))).toBe('on');
    expect(target.variation(KEY, 'production', user('y', { plan: 'free' }))).toBe('off');
    const broken = { ...parsed, segments: parsed.segments.filter((segment) => segment.key !== 'pilot') };
    expect(refusal(() => target.importConfig('ben', JSON.stringify(broken)))).toBe('unknown_segment');
    expect(target.segments().map((segment) => segment.key)).toEqual(['eu', 'pilot']);
    const before = JSON.parse(setup().exportConfig()) as Record<string, unknown>;
    delete before['segments'];
    target.importConfig('ben', JSON.stringify(before));
    expect(target.segments()).toEqual([]);
    expect(target.variation(KEY, 'production', user('vip'))).toBe('off');
  });
});

describe('what already held still holds', () => {
  it('rules of conditions, targets and explanations work as before', () => {
    const service = setup();
    service.setRules('ana', KEY, 'production', [
      { id: 'pro', conditions: [{ attribute: 'plan', op: 'eq', value: 'pro' }], serve: { variation: 'on' } },
    ]);
    service.setTargets('ana', KEY, 'production', { off: ['u9'] });
    expect(service.variation(KEY, 'production', user('u1', { plan: 'pro' }))).toBe('on');
    expect(service.variation(KEY, 'production', user('u9', { plan: 'pro' }))).toBe('off');
    expect(service.explain(KEY, 'production', user('u1', { plan: 'pro' }))).toBe('on: rule pro matched (plan eq pro)');
    expect(refusal(() => service.setRules('ana', KEY, 'production', [{ id: 'empty', conditions: [], serve: { variation: 'on' } }]))).toBe(
      'invalid_rule',
    );
  });
});
