import { describe, expect, it } from 'vitest';
import { resolvePortV4 } from '../snapshot/src/index.js';

describe('i18-config-default-v4 acceptance', () => {
  it('case 1: an absent port falls back to 3000 (v3)', () => {
    expect(resolvePortV4({})).toEqual(3000);
  });
  it('case 2: an explicit port wins', () => {
    expect(resolvePortV4({ port: 8080 })).toEqual(8080);
  });
});
