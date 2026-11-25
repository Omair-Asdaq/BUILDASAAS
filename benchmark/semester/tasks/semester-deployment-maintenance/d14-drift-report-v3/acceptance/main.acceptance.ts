import { describe, expect, it } from 'vitest';
import { driftReportV3 } from '../snapshot/src/index.js';

describe('d14-drift-report-v3 acceptance', () => {
  it('case 1: a changed value is drift (v2)', () => {
    expect(driftReportV3({ port: 8002 }, { port: 9000 })).toEqual(["port"]);
  });
  it('case 2: an extra actual key is drift', () => {
    expect(driftReportV3({}, { extra: 2 })).toEqual(["extra"]);
  });
});
