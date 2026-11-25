import { describe, expect, it } from 'vitest';
import { healthSummary } from '../snapshot/src/index.js';

describe('d02-health-summary acceptance', () => {
  it('case 1: a missing required probe is unhealthy (v0)', () => {
    expect(healthSummary([{ name: 'db', ok: true }], ['db', 'cache0'])).toEqual({"healthy":false,"failed":["cache0"]});
  });
  it('case 2: all probes healthy', () => {
    expect(healthSummary([{ name: 'db', ok: true }], ['db'])).toEqual({"healthy":true,"failed":[]});
  });
});
