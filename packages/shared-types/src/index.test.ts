import { describe, expect, it } from 'vitest';
import { MODEL_TIERS, isTrusted } from './index.js';

describe('shared-types', () => {
  it('exposes the three model tiers', () => {
    expect(MODEL_TIERS).toHaveLength(3);
  });

  it('identifies trusted labels', () => {
    expect(isTrusted('trusted')).toBe(true);
    expect(isTrusted('untrusted')).toBe(false);
  });
});
