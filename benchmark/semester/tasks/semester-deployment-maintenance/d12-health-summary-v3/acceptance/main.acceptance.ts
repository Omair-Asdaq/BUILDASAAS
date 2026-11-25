import { describe, expect, it } from 'vitest';
import { healthSummaryV3 } from '../snapshot/src/index.js';

describe('d12-health-summary-v3 acceptance', () => {
  it('case 1: a missing required probe is unhealthy (v2)', () => {
    expect(healthSummaryV3([{ name: 'db', ok: true }], ['db', 'cache2'])).toEqual({"healthy":false,"failed":["cache2"]});
  });
  it('case 2: all probes healthy', () => {
    expect(healthSummaryV3([{ name: 'db', ok: true }], ['db'])).toEqual({"healthy":true,"failed":[]});
  });
});
