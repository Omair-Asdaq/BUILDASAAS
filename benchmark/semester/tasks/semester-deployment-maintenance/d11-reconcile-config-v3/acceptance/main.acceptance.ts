import { describe, expect, it } from 'vitest';
import { reconcileV3 } from '../snapshot/src/index.js';

describe('d11-reconcile-config-v3 acceptance', () => {
  it('case 1: a changed value is reconciled (v2)', () => {
    expect(reconcileV3({ port: '8002' }, { port: '9000' })).toEqual({"port":"8002"});
  });
  it('case 2: a stale key is removed', () => {
    expect(reconcileV3({}, { extra: 'x' })).toEqual({"extra":"<remove>"});
  });
});
