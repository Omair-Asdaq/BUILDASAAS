import { describe, expect, it } from 'vitest';
import { resolvePort } from '../snapshot/src/index.js';

describe('i03-config-default acceptance', () => {
  it('case 1: an absent port falls back to 3000 (v0)', () => {
    expect(resolvePort({})).toEqual(3000);
  });
  it('case 2: an explicit port wins', () => {
    expect(resolvePort({ port: 8080 })).toEqual(8080);
  });
});
