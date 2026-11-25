import { describe, expect, it } from 'vitest';
import { summariseWithLog } from '../snapshot/src/index.js';

describe('i05-observability-missing acceptance', () => {
  it('case 1: the summary emits one audit line (v0)', () => {
    expect(summariseWithLog([0, 1, 2])).toEqual({"total":3,"log":["summarised 3 value(s)"]});
  });
});
