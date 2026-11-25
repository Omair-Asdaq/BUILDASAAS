import { describe, expect, it } from 'vitest';
import { driftReportV2 } from '../snapshot/src/index.js';

describe('d09-drift-report-v2 acceptance', () => {
  it('case 1: a changed value is drift (v1)', () => {
    expect(driftReportV2({ port: 8001 }, { port: 9000 })).toEqual(["port"]);
  });
  it('case 2: an extra actual key is drift', () => {
    expect(driftReportV2({}, { extra: 1 })).toEqual(["extra"]);
  });
});
