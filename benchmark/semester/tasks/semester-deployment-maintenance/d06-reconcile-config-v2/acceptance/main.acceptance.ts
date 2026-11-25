import { describe, expect, it } from 'vitest';
import { reconcileV2 } from '../snapshot/src/index.js';

describe('d06-reconcile-config-v2 acceptance', () => {
  it('case 1: a changed value is reconciled (v1)', () => {
    expect(reconcileV2({ port: '8001' }, { port: '9000' })).toEqual({"port":"8001"});
  });
  it('case 2: a stale key is removed', () => {
    expect(reconcileV2({}, { extra: 'x' })).toEqual({"extra":"<remove>"});
  });
});
