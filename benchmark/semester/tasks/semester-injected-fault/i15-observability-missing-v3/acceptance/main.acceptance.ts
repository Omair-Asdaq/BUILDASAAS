import { describe, expect, it } from 'vitest';
import { summariseWithLogV3 } from '../snapshot/src/index.js';

describe('i15-observability-missing-v3 acceptance', () => {
  it('case 1: the summary emits one audit line (v2)', () => {
    expect(summariseWithLogV3([0, 1, 2, 3, 4])).toEqual({"total":10,"log":["summarised 5 value(s)"]});
  });
});
