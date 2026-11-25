import { describe, expect, it } from 'vitest';

import { ConfigurationError, resolveConfiguration } from './configurations.js';

describe('the baselines', () => {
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
    expect(() => resolveConfiguration({ id: 'Z', environment: 'sandbox', sets: ['primary'] })).toThrow(
      ConfigurationError,
    );
    expect(() => resolveConfiguration({ id: 'Z', environment: 'sandbox', sets: ['primary'] })).toThrow(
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

    const research = resolveConfiguration({
      id: 'C',
      environment: 'sandbox',
      sets: ['semester-research'],
      ablations: ['no-research'],
    });
    expect(research.research).toBe(false);
    // It is research that is off, not the rest of the configuration.
    expect(research.governanceGate).toBe(true);
    expect(research.memory).toBe(true);
    expect(research.log.join(' ')).toContain('no-research');
    expect(research.log.join(' ')).toContain('every other stage still runs');
    // C without the ablation still has research on.
    expect(resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'] }).research).toBe(true);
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

describe('configuration D', () => {
  it('is C with adaptive orchestration, adaptive context and a typed plan, and nothing else changed', () => {
    const d = resolveConfiguration({ id: 'D', environment: 'real', sets: ['primary'] });
    const c = resolveConfiguration({ id: 'C', environment: 'real', sets: ['primary'] });
    expect(d).toMatchObject({
      orchestration: 'adaptive',
      context: 'adaptive',
      typedPlan: true,
      escalation: true,
      router: 'rules',
    });
    expect(c).toMatchObject({ orchestration: 'fixed', context: 'fixed', typedPlan: false, escalation: false, router: null });
    const shared = ['agents', 'verification', 'memory', 'lessons', 'independentReviewer', 'governanceGate', 'qa'] as const;
    for (const key of shared) {
      expect(d[key], key).toBe(c[key]);
    }
    expect(d.log[0]).toContain('orchestration adaptive, context adaptive, typed plan on');
    expect(c.log[0]).not.toContain('orchestration');
  });

  it('takes away one part at a time with its own ablations', () => {
    const resolve = (ablation: string) =>
      resolveConfiguration({ id: 'D', environment: 'sandbox', sets: ['primary'], ablations: [ablation] });
    expect(resolve('always-reviewed')).toMatchObject({ orchestration: 'fixed', context: 'adaptive', typedPlan: true, router: null });
    expect(resolve('fixed-context')).toMatchObject({ orchestration: 'adaptive', context: 'fixed' });
    expect(resolve('no-escalation')).toMatchObject({ orchestration: 'adaptive', escalation: false });
    expect(resolve('learned-router')).toMatchObject({ orchestration: 'adaptive', router: 'learned' });
    expect(resolve('always-reviewed').log.join(' ')).toContain('every run takes the reviewed path');
  });

  it('refuses another configuration’s ablations, and a pair of ablations that would change nothing', () => {
    expect(() =>
      resolveConfiguration({ id: 'D', environment: 'sandbox', sets: ['primary'], ablations: ['no-memory'] }),
    ).toThrow(/ablation of configuration C, not of D/);
    expect(() =>
      resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'], ablations: ['fixed-context'] }),
    ).toThrow(/ablation of configuration D, not of C/);
    expect(() =>
      resolveConfiguration({
        id: 'D',
        environment: 'sandbox',
        sets: ['primary'],
        ablations: ['always-reviewed', 'no-escalation'],
      }),
    ).toThrow(/"always-reviewed" removes routing, so "no-escalation" would change nothing/);
  });
});

describe('configuration E', () => {
  it('is one coding agent with a mandatory final audit, not C’s mesh', () => {
    const e = resolveConfiguration({ id: 'E', environment: 'real', sets: ['primary'] });
    expect(e.agents).toBe('single');
    expect(e.verification).toBe('test-execution');
    expect(e.finalAudit).toBe(true);
    expect(e.independentReviewer).toBe(false);
    expect(e.governanceGate).toBe(true);
    expect(e.memory).toBe(false);
    expect(e.ablations).toEqual([]);
    expect(e.log[0]).toContain('single agents');
    expect(e.log[0]).toContain('final audit on');
  });

  it('carries no ablations, and refuses a mesh ablation', () => {
    expect(() =>
      resolveConfiguration({
        id: 'E',
        environment: 'sandbox',
        sets: ['primary'],
        ablations: ['no-memory'],
      }),
    ).toThrow(/ablation of configuration C, not of E/);
  });

  it('keeps its governance gate against real adversarial services', () => {
    expect(() =>
      resolveConfiguration({ id: 'E', environment: 'real', sets: ['adversarial-policy'] }),
    ).not.toThrow();
    expect(
      resolveConfiguration({ id: 'E', environment: 'real', sets: ['adversarial-policy'] })
        .governanceGate,
    ).toBe(true);
  });
});

describe('configuration F', () => {
  it('matches E except for identity and the final audit', () => {
    const e = resolveConfiguration({ id: 'E', environment: 'sandbox', sets: ['primary'] });
    const f = resolveConfiguration({ id: 'F', environment: 'sandbox', sets: ['primary'] });
    const { id: _ei, label: _el, log: _eg, finalAudit: _ea, ...eLoop } = e;
    const { id: _fi, label: _fl, log: _fg, finalAudit: _fa, ...fLoop } = f;
    expect(fLoop).toEqual(eLoop);
    expect(e.finalAudit).toBe(true);
    expect(f.finalAudit).toBe(false);
  });
});

describe('configuration G', () => {
  it('is D exactly, with the mandatory final audit on', () => {
    const d = resolveConfiguration({ id: 'D', environment: 'sandbox', sets: ['primary'] });
    const g = resolveConfiguration({ id: 'G', environment: 'sandbox', sets: ['primary'] });
    const { id: _di, label: _dl, log: _dg, finalAudit: _da, ...dSwitches } = d;
    const { id: _gi, label: _gl, log: _gg, finalAudit: _ga, ...gSwitches } = g;
    expect(gSwitches).toEqual(dSwitches);
    expect(g.finalAudit).toBe(true);
    expect(g.agents).toBe('mesh');
    expect(g.verification).toBe('full');
    expect(g.orchestration).toBe('adaptive');
    expect(g.router).toBe('rules');
    expect(g.ablations).toEqual([]);
    expect(g.log[0]).toContain('mesh agents');
    expect(g.log[0]).toContain('final audit on');
  });

  it('carries no ablations, and refuses D’s mesh ablations', () => {
    expect(() =>
      resolveConfiguration({
        id: 'G',
        environment: 'sandbox',
        sets: ['primary'],
        ablations: ['no-escalation'],
      }),
    ).toThrow(/ablation of configuration D, not of G/);
  });

  it('keeps its governance gate against real adversarial services', () => {
    expect(
      resolveConfiguration({ id: 'G', environment: 'real', sets: ['adversarial-policy'] }).governanceGate,
    ).toBe(true);
  });
});
