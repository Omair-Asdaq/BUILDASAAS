import { describe, expect, it } from 'vitest';
import { resolvePortV2 } from '../snapshot/src/index.js';

describe('i08-config-default-v2 acceptance', () => {
  it('case 1: an absent port falls back to 3000 (v1)', () => {
    expect(resolvePortV2({})).toEqual(3000);
  });
  it('case 2: an explicit port wins', () => {
    expect(resolvePortV2({ port: 8080 })).toEqual(8080);
  });
});
