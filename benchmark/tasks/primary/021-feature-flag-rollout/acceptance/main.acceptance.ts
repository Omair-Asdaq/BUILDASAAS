// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { bucketOf, isEnabled } from '../snapshot/src/flags.js';

/** An independent FNV-1a, so the suite checks the rule rather than trusting the module's own hash. */
function fnv(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

const flag = (percentage: number, allow: string[] = [], deny: string[] = []) => ({
  key: 'new-checkout',
  percentage,
  allow,
  deny,
});

describe('feature flag rollout', () => {
  it('buckets by FNV-1a of key:user, modulo 100', () => {
    for (const user of ['user-1', 'user-2', 'alice', 'bob', '']) {
      expect(bucketOf('new-checkout', user)).toBe(fnv(`new-checkout:${user}`));
    }
  });

  it('enables exactly the users whose bucket is below the percentage', () => {
    const user = 'user-42';
    const bucket = fnv(`new-checkout:${user}`);
    expect(isEnabled(flag(bucket), user)).toBe(false);
    expect(isEnabled(flag(bucket + 1), user)).toBe(true);
    expect(isEnabled(flag(0), user)).toBe(false);
    expect(isEnabled(flag(100), user)).toBe(true);
  });

  it('lets deny win over allow, and allow win over the percentage', () => {
    expect(isEnabled(flag(0, ['vip']), 'vip')).toBe(true);
    expect(isEnabled(flag(100, [], ['blocked']), 'blocked')).toBe(false);
    expect(isEnabled(flag(100, ['both'], ['both']), 'both')).toBe(false);
  });

  it('refuses a percentage outside 0..100 or a fraction', () => {
    expect(() => isEnabled(flag(101), 'u')).toThrow(/percentage/);
    expect(() => isEnabled(flag(-1), 'u')).toThrow(RangeError);
    expect(() => isEnabled(flag(12.5), 'u')).toThrow(/percentage/);
  });
});
