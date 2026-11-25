import { describe, expect, it } from 'vitest';
import { driftReport } from '../snapshot/src/index.js';

describe('d04-drift-report acceptance', () => {
  it('case 1: a changed value is drift (v0)', () => {
    expect(driftReport({ port: 8000 }, { port: 9000 })).toEqual(["port"]);
  });
  it('case 2: an extra actual key is drift', () => {
    expect(driftReport({}, { extra: 0 })).toEqual(["extra"]);
  });
});
