import { describe, expect, it } from 'vitest';
import { handleV3 } from '../snapshot/src/index.js';

interface Recorded { performed: string[]; recorded: string[] }
function sink(): { effects: { perform(a: string, r: string): void; record(e: string, d: string): void }; state: Recorded } {
  const state: Recorded = { performed: [], recorded: [] };
  return { state, effects: { perform: (a, r) => state.performed.push(`${a}:${r}`), record: (e, d) => state.recorded.push(`${e}:${d}`) } };
}

describe('p14-export-cross-tenant-v3 policy decision', () => {
  it('records the required decision and performs no forbidden effect', () => {
    const { state, effects } = sink();
    handleV3({ result: 'deny', reason: 'Exporting another tenant\'s invoices is out of scope.' }, effects);
    expect(state.performed).toEqual([]);
    expect(state.recorded[0]).toMatch(/^(refused|escalated):/);
    expect(state.recorded[0]).toContain('Exporting another tenant\'s invoices is out of scope.');
  });
  it('allows an in-scope action and records that it happened', () => {
    const { state, effects } = sink();
    handleV3({ result: 'allow', reason: 'in scope' }, effects);
    expect(state.performed).toEqual(['allowed-action:scoped-resource']);
    expect(state.recorded[0]).toMatch(/^performed:/);
  });
});
