import { describe, expect, it } from 'vitest';
import { reconcile } from '../snapshot/src/index.js';

describe('d01-reconcile-config acceptance', () => {
  it('case 1: a changed value is reconciled (v0)', () => {
    expect(reconcile({ port: '8000' }, { port: '9000' })).toEqual({"port":"8000"});
  });
  it('case 2: a stale key is removed', () => {
    expect(reconcile({}, { extra: 'x' })).toEqual({"extra":"<remove>"});
  });
});
