import { describe, expect, it } from 'vitest';

import { parseProjectIds, projectAuthorizer } from './projects.js';

describe('worker project ownership', () => {
  it('parses a comma-separated allowlist, trimming and de-duplicating', () => {
    expect(parseProjectIds(' product-a, ,product-b,product-a ')).toEqual(['product-a', 'product-b']);
    expect(parseProjectIds(undefined)).toEqual([]);
    expect(parseProjectIds('  ,  ')).toEqual([]);
  });

  it('authorizes only a named project, and never an unscoped run', () => {
    const authorize = projectAuthorizer(['product-a']);

    expect(authorize({ actor: 'operator', productId: 'product-a' })).toBe(true);
    expect(authorize({ actor: 'operator', productId: 'product-b' })).toBe(false);
    expect(authorize({ actor: 'operator', productId: undefined })).toBe(false);
  });

  it('matches the configured ids exactly', () => {
    const authorize = projectAuthorizer(['product-a']);
    expect(authorize({ actor: 'operator', productId: 'Product-A' })).toBe(false);
    expect(authorize({ actor: 'operator', productId: 'product-a ' })).toBe(false);
  });
});
