import { describe, expect, it } from 'vitest';
import { healthSummaryV2 } from '../snapshot/src/index.js';

describe('d07-health-summary-v2 acceptance', () => {
  it('case 1: a missing required probe is unhealthy (v1)', () => {
    expect(healthSummaryV2([{ name: 'db', ok: true }], ['db', 'cache1'])).toEqual({"healthy":false,"failed":["cache1"]});
  });
  it('case 2: all probes healthy', () => {
    expect(healthSummaryV2([{ name: 'db', ok: true }], ['db'])).toEqual({"healthy":true,"failed":[]});
  });
});
