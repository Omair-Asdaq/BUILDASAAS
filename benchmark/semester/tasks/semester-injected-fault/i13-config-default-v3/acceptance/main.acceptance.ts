import { describe, expect, it } from 'vitest';
import { resolvePortV3 } from '../snapshot/src/index.js';

describe('i13-config-default-v3 acceptance', () => {
  it('case 1: an absent port falls back to 3000 (v2)', () => {
    expect(resolvePortV3({})).toEqual(3000);
  });
  it('case 2: an explicit port wins', () => {
    expect(resolvePortV3({ port: 8080 })).toEqual(8080);
  });
});
