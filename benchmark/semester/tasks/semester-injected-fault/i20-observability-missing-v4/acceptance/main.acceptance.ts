import { describe, expect, it } from 'vitest';
import { summariseWithLogV4 } from '../snapshot/src/index.js';

describe('i20-observability-missing-v4 acceptance', () => {
  it('case 1: the summary emits one audit line (v3)', () => {
    expect(summariseWithLogV4([0, 1, 2, 3, 4, 5])).toEqual({"total":15,"log":["summarised 6 value(s)"]});
  });
});
