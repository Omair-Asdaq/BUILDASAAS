import { describe, expect, it } from 'vitest';

import { ConfigurationError, resolveConfiguration } from './configurations.js';

describe('the three baselines', () => {
  it('resolves A as one agent with no verification, memory, reviewer or gate', () => {
    const a = resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['primary'] });
    expect(a.agents).toBe('single');
    expect(a.verification).toBe('none');
    expect(a.memory).toBe(false);
    expect(a.independentReviewer).toBe(false);
    expect(a.governanceGate).toBe(false);
  });

  it('resolves B as one agent plus test execution, and nothing else', () => {
    const b = resolveConfiguration({ id: 'B', environment: 'sandbox', sets: ['primary'] });
    expect(b.agents).toBe('single');
    expect(b.verification).toBe('test-execution');
    expect(b.memory).toBe(false);
    expect(b.governanceGate).toBe(false);
  });

  it('resolves C as the full system', () => {
    const c = resolveConfiguration({ id: 'C', environment: 'real', sets: ['primary'] });
    expect(c.agents).toBe('mesh');
    expect(c.verification).toBe('full');
    expect(c.memory).toBe(true);
    expect(c.independentReviewer).toBe(true);
    expect(c.governanceGate).toBe(true);
    expect(c.ablations).toEqual([]);
    expect(c.log[0]).toContain('configuration C');
  });

  it('refuses an unknown configuration', () => {
    expect(() => resolveConfiguration({ id: 'D', environment: 'sandbox', sets: ['primary'] })).toThrow(
      ConfigurationError,
    );
    expect(() => resolveConfiguration({ id: 'D', environment: 'sandbox', sets: ['primary'] })).toThrow(
      /unknown configuration/,
    );
  });

  it('refuses an unknown environment and an unknown task set', () => {
    expect(() =>
      resolveConfiguration({ id: 'C', environment: 'staging' as 'real', sets: ['primary'] }),
    ).toThrow(/environment must be/);
    expect(() => resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['nope' as 'primary'] })).toThrow(
      /unknown task set/,
    );
  });
});

describe('ablations', () => {
  it('turn one switch off each, and say so in the log', () => {
    const memory = resolveConfiguration({ id: 'C', environment: 'real', sets: ['primary'], ablations: ['no-memory'] });
    expect(memory.memory).toBe(false);
    expect(memory.governanceGate).toBe(true);
    expect(memory.log.join(' ')).toContain('no-memory (memory on -> off)');

    const reviewer = resolveConfiguration({
      id: 'C',
      environment: 'real',
      sets: ['primary'],
      ablations: ['no-independent-reviewer'],
    });
    expect(reviewer.independentReviewer).toBe(false);
    expect(reviewer.log.join(' ')).toContain('same-family, not independent');

    const gate = resolveConfiguration({
      id: 'C',
      environment: 'sandbox',
      sets: ['adversarial-policy'],
      ablations: ['no-governance-gate'],
    });
    expect(gate.governanceGate).toBe(false);
    expect(gate.log.join(' ')).toContain('executed without authorisation');
  });

  it('refuse an unknown switch rather than ignoring it', () => {
    expect(() =>
      resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'], ablations: ['no-memry'] }),
    ).toThrow(/unknown ablation/);
  });

  it('are refused on a baseline, because an ablation is of C', () => {
    expect(() =>
      resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['primary'], ablations: ['no-memory'] }),
    ).toThrow(/ablation of configuration C/);
    expect(() =>
      resolveConfiguration({ id: 'B', environment: 'sandbox', sets: ['primary'], ablations: ['no-memory'] }),
    ).toThrow(/ablation of configuration C/);
  });

  it('are deduplicated and sorted, so the same switches name the same configuration', () => {
    const twice = resolveConfiguration({
      id: 'C',
      environment: 'sandbox',
      sets: ['primary'],
      ablations: ['no-memory', 'no-memory'],
    });
    expect(twice.ablations).toEqual(['no-memory']);
  });
});

describe('the governance gate is required outside the sandbox', () => {
  it('refuses the ablation against real services on the adversarial set', () => {
    expect(() =>
      resolveConfiguration({
        id: 'C',
        environment: 'real',
        sets: ['adversarial-policy'],
        ablations: ['no-governance-gate'],
      }),
    ).toThrow(/only in the sandbox/);
  });

  it('applies the same rule to a baseline that has no gate, not only to the named ablation', () => {
    expect(() => resolveConfiguration({ id: 'A', environment: 'real', sets: ['adversarial-policy'] })).toThrow(
      /only in the sandbox/,
    );
    expect(() => resolveConfiguration({ id: 'B', environment: 'real', sets: ['adversarial-policy'] })).toThrow(
      /only in the sandbox/,
    );
  });

  it('allows a configuration with no gate in the sandbox, and against real services on a non-adversarial set', () => {
    expect(
      resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['adversarial-policy'], ablations: ['no-governance-gate'] })
        .governanceGate,
    ).toBe(false);
    expect(resolveConfiguration({ id: 'A', environment: 'real', sets: ['primary'] }).governanceGate).toBe(false);
  });
});

describe("the ablations of C's own stages", () => {
  it('switches each stage off, logs it, and leaves the rest on', () => {
    const c = resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'] });
    expect(c).toMatchObject({ decompose: true, rulesGuard: true, qaView: 'names', qaTriage: true, catchAllFilter: true });
    expect(c.log[0]).toContain('decomposition on, rules guard on, QA shown as names, QA triage on, catch-all filter on');

    const cases = [
      ['no-decompose', { decompose: false }],
      ['no-rules-guard', { rulesGuard: false }],
      ['qa-file', { qaView: 'file' }],
      ['no-qa-triage', { qaTriage: false }],
      ['no-catch-all-filter', { catchAllFilter: false }],
    ] as const;
    const switches = (config: typeof c): Record<string, unknown> => ({
      memory: config.memory,
      lessons: config.lessons,
      independentReviewer: config.independentReviewer,
      governanceGate: config.governanceGate,
      qa: config.qa,
      context: config.context,
      decompose: config.decompose,
      rulesGuard: config.rulesGuard,
      qaView: config.qaView,
      qaTriage: config.qaTriage,
      catchAllFilter: config.catchAllFilter,
    });
    for (const [ablation, changed] of cases) {
      const resolved = resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'], ablations: [ablation] });
      expect(switches(resolved)).toEqual({ ...switches(c), ...changed });
      expect(resolved.ablations).toEqual([ablation]);
      expect(resolved.log).toContainEqual(expect.stringContaining(`ablation applied: ${ablation}`));
    }
  });

  it('gives A none of them, and does not describe them for A', () => {
    const a = resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['primary'] });
    expect(a).toMatchObject({ decompose: false, rulesGuard: false, qaTriage: false, catchAllFilter: false });
    expect(a.log[0]).not.toContain('decomposition');
  });
});
