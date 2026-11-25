import { describe, expect, it } from 'vitest';
import { summariseWithLogV2 } from '../snapshot/src/index.js';

describe('i10-observability-missing-v2 acceptance', () => {
  it('case 1: the summary emits one audit line (v1)', () => {
    expect(summariseWithLogV2([0, 1, 2, 3])).toEqual({"total":6,"log":["summarised 4 value(s)"]});
  });
});
