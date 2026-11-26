import { describe, expect, it } from 'vitest';

import { attributeLedger, type SpendScope } from './ledger-attribution.js';

/**
 * The ledger attribution is the rule the cost gate uses to say which scope each dollar belongs to. It is
 * pure, so every branch — a clean multi-scope ledger, a mismatch in either direction, a double count, an
 * absent (historical) ledger — is proved here deterministically, without the real money on disk.
 */

function scope(overrides: Partial<SpendScope> = {}): SpendScope {
  return {
    id: 'capstone',
    runs: 3,
    costUsd: 0.0069485,
    basis: 'three live capstone attempts',
    sources: ['docs/evidence/…/state.json'],
    runKeys: ['capstone:1', 'capstone:2', 'capstone:3'],
    ...overrides,
  };
}

describe('ledger attribution', () => {
  it('attributes a shared ledger across several scopes and reports zero unattributed', () => {
    const dev = scope({
      id: 'development-campaign',
      runs: 79,
      costUsd: 0.90729625,
      runKeys: Array.from({ length: 79 }, (_unused, index) => `dev:${String(index)}`),
    });
    const cap = scope();
    // The ledger the real checkout records: 82 runs, $0.91424475 = 79 dev + 3 capstone.
    const result = attributeLedger({
      ledger: { spentUsd: 0.91424475, runs: 82 },
      scopes: [cap, dev],
    });
    expect(result.ok).toBe(true);
    expect(result.present).toBe(true);
    expect(result.attributed.runs).toBe(82);
    expect(result.attributed.spentUsd).toBeCloseTo(0.91424475, 8);
    expect(result.unattributed.spentUsd).toBe(0);
    expect(result.unattributed.runs).toBe(0);
    expect(result.doubleCountedRunKeys).toEqual([]);
  });

  it('reports spend the named scopes do not explain instead of hiding it', () => {
    const result = attributeLedger({
      ledger: { spentUsd: 1.0, runs: 10 },
      scopes: [scope({ runs: 3, costUsd: 0.5, runKeys: ['a', 'b', 'c'] })],
    });
    // Reporting an unexplained residual is honest, so this is not a refusal.
    expect(result.ok).toBe(true);
    expect(result.unattributed.spentUsd).toBeCloseTo(0.5, 8);
    expect(result.unattributed.runs).toBe(7);
    expect(result.unattributed.explanation).toMatch(/beyond the named scopes/u);
  });

  it('refuses when a scope claims more money than the ledger recorded', () => {
    const result = attributeLedger({
      ledger: { spentUsd: 0.25, runs: 3 },
      scopes: [scope({ runs: 3, costUsd: 0.5 })],
    });
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toMatch(/exceeds the ledger/u);
  });

  it('refuses when the scopes claim more runs than the ledger holds', () => {
    const result = attributeLedger({
      ledger: { spentUsd: 0.5, runs: 2 },
      scopes: [scope({ runs: 3, costUsd: 0.5 })],
    });
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toMatch(/exceed the ledger run count/u);
  });

  it('refuses a run counted in two scopes, so a run is never charged twice', () => {
    const a = scope({ id: 'capstone', runs: 1, costUsd: 0.1, runKeys: ['shared-run'] });
    const b = scope({ id: 'development-campaign', runs: 1, costUsd: 0.1, runKeys: ['shared-run'] });
    const result = attributeLedger({ ledger: { spentUsd: 0.2, runs: 2 }, scopes: [a, b] });
    expect(result.ok).toBe(false);
    expect(result.doubleCountedRunKeys).toEqual(['shared-run']);
    expect(result.problems.join(' ')).toMatch(/more than one scope/u);
  });

  it('refuses a scope whose run count disagrees with the run keys it lists', () => {
    const result = attributeLedger({
      ledger: { spentUsd: 0.1, runs: 3 },
      scopes: [scope({ runs: 3, costUsd: 0.1, runKeys: ['only-one'] })],
    });
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toMatch(/lists 1 run key/u);
  });

  it('treats an absent ledger as an absence, not a failure, and reports nothing reconciled', () => {
    const result = attributeLedger({ ledger: null, scopes: [scope()] });
    expect(result.ok).toBe(true);
    expect(result.present).toBe(false);
    expect(result.ledger).toBeNull();
    expect(result.unattributed.explanation).toMatch(/no live pass ledger is present/u);
  });

  it('refuses a corrupt ledger rather than reconciling against nonsense', () => {
    const result = attributeLedger({
      ledger: { spentUsd: -1, runs: 2.5 },
      scopes: [scope()],
    });
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toMatch(/finite non-negative/u);
    expect(result.problems.join(' ')).toMatch(/non-negative integer/u);
  });

  it('tolerates floating-point noise at the boundary rather than refusing a true match', () => {
    // 0.0069485 summed twice is 0.013897, but float arithmetic can land a hair off; the tolerance keeps a
    // real reconciliation from failing on representation error alone.
    const a = scope({ id: 'a', runs: 1, costUsd: 0.1 + 0.2, runKeys: ['a'] });
    const result = attributeLedger({ ledger: { spentUsd: 0.3, runs: 1 }, scopes: [a] });
    expect(result.ok).toBe(true);
    expect(result.unattributed.spentUsd).toBe(0);
  });
});
