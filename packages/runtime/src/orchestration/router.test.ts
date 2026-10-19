import { describe, expect, it } from 'vitest';

import { budgetStop, escalate, parseLearnedTable, parseRouterRules, route } from './router.js';
import type { RouterRules } from './router.js';
import { ROUTER_V1 } from './router-v1.js';
import type { EscalationTrigger, Strategy, StrategyDecision, TaskProfile } from './types.js';

const RULES: RouterRules = {
  version: 'router@test',
  reviewedOnRisk: ['removes-safeguard', 'security', 'data-deletion', 'conflicts-rule-doc'],
  reviewedAmbiguity: 3,
  clarifyAmbiguity: 2,
  reviewedWithoutTests: true,
  escalateUntestedPass: true,
  checkedImpactFiles: 4,
  checkedLines: 2000,
  checkedInterfaces: 3,
};

const SMALL: TaskProfile = {
  fileCount: 3,
  lines: 120,
  specChars: 200,
  impactSize: 2,
  interfacesTouched: 1,
  hasVisibleTests: true,
  riskFlags: [],
  ambiguity: 0,
};

const OPTIONS = { rules: RULES, maxRevisions: 3, qaAvailable: true };

const NONE = { qa: false, planCritique: false, review: false };

describe('route', () => {
  it('maps each profile to the cheapest strategy its evidence allows', () => {
    const cases: [string, Partial<TaskProfile>, Strategy, StrategyDecision['insert']][] = [
      ['small and low-risk', {}, 'direct', NONE],
      ['many files in reach', { impactSize: 5 }, 'checked', NONE],
      ['a large repository', { lines: 2500 }, 'checked', NONE],
      ['several interfaces touched', { interfacesTouched: 3 }, 'checked', NONE],
      [
        'a risk the rules name',
        { riskFlags: ['security'] },
        'reviewed',
        { qa: false, planCritique: true, review: true },
      ],
      ['a risk the rules do not name', { riskFlags: ['auth'] }, 'direct', NONE],
      ['ambiguous', { ambiguity: 3 }, 'reviewed', { qa: false, planCritique: false, review: true }],
      [
        'no tests of its own',
        { hasVisibleTests: false },
        'reviewed',
        { qa: true, planCritique: false, review: true },
      ],
    ];
    for (const [name, change, strategy, insert] of cases) {
      const decision = route({ ...SMALL, ...change }, OPTIONS);
      expect(decision.strategy, name).toBe(strategy);
      expect(decision.insert, name).toEqual(insert);
      expect(decision.routerVersion, name).toBe('router@test');
      expect(decision.maxRevisions, name).toBe(3);
      expect(decision.reasons.length, name).toBeGreaterThan(0);
    }
  });

  it('applies a learned table above the floors, never below them', () => {
    const learned = {
      version: 'router@2-learned',
      table: { 'small/plain/tested': 'checked', 'small/risky/tested': 'direct' } as const,
    };
    const plain = route(SMALL, { ...OPTIONS, learned });
    expect(plain.strategy).toBe('checked');
    expect(plain.routerVersion).toBe('router@2-learned');

    const risky = route({ ...SMALL, riskFlags: ['security'] }, { ...OPTIONS, learned });
    expect(risky.strategy).toBe('reviewed');
  });

  it('moves a choice down to a rung the budget affords, but never below the floor', () => {
    const expectedCostUsd = { direct: 0.1, checked: 0.3, reviewed: 0.9 };
    const large = { ...SMALL, impactSize: 9 };
    expect(
      route(large, { ...OPTIONS, budget: { remainingUsd: 0.2, expectedCostUsd } }).strategy,
    ).toBe('direct');
    expect(
      route(large, { ...OPTIONS, budget: { remainingUsd: 1, expectedCostUsd } }).strategy,
    ).toBe('checked');
    expect(
      route(large, { ...OPTIONS, budget: { remainingUsd: null, expectedCostUsd } }).strategy,
    ).toBe('checked');

    const risky = { ...SMALL, riskFlags: ['data-deletion' as const] };
    const floored = route(risky, { ...OPTIONS, budget: { remainingUsd: 0.01, expectedCostUsd } });
    expect(floored.strategy).toBe('reviewed');
  });
});

describe('escalate', () => {
  const decisions: Record<Strategy, StrategyDecision> = {
    direct: route(SMALL, OPTIONS),
    checked: route({ ...SMALL, impactSize: 5 }, OPTIONS),
    reviewed: route({ ...SMALL, riskFlags: ['security'] }, OPTIONS),
  };

  it('climbs one rung on evidence, and only where there is one', () => {
    const context = {
      attempt: 1,
      detail: 'build failed',
      qaAvailable: true,
      hasVisibleTests: true,
    };
    const cases: [Strategy, EscalationTrigger, Strategy | null][] = [
      ['direct', 'checks-failed', 'checked'],
      ['direct', 'no-candidate', 'checked'],
      ['checked', 'checks-failed', null],
      ['direct', 'anomaly', 'reviewed'],
      ['checked', 'anomaly', 'reviewed'],
      ['checked', 'open-questions', 'reviewed'],
      ['direct', 'untested-pass', 'reviewed'],
      ['reviewed', 'anomaly', null],
      ['reviewed', 'checks-failed', null],
    ];
    for (const [from, trigger, to] of cases) {
      const next = escalate(decisions[from], trigger, context);
      expect(next?.decision.strategy ?? null, `${from} on ${trigger}`).toBe(to);
      if (next !== null) {
        expect(next.escalation).toEqual({ from, to, trigger, attempt: 1, detail: 'build failed' });
        expect(next.decision.reasons.at(-1)).toBe(
          `escalated ${from} → ${String(to)} on ${trigger}: build failed`,
        );
        expect(next.decision.routerVersion).toBe('router@test');
      }
    }
  });

  it('brings the QA leg in on the climb to reviewed only where the repository has no tests', () => {
    const untested = escalate(decisions.checked, 'anomaly', {
      attempt: 2,
      detail: 'stuck',
      qaAvailable: true,
      hasVisibleTests: false,
    });
    expect(untested?.decision.insert).toEqual({ qa: true, planCritique: false, review: true });

    const testedRepo = escalate(decisions.checked, 'anomaly', {
      attempt: 2,
      detail: 'stuck',
      qaAvailable: true,
      hasVisibleTests: true,
    });
    expect(testedRepo?.decision.insert.qa).toBe(false);
  });
});

describe('budgetStop', () => {
  it('stops a run that has spent its budget or cannot afford its next attempt', () => {
    expect(budgetStop(0.5, undefined, 0.2)).toBeNull();
    // A cost that was not reported cannot be held to a budget.
    expect(budgetStop(null, 1, 0.2)).toBeNull();
    expect(budgetStop(0.5, 1, 0.2)).toBeNull();
    expect(budgetStop(1, 1, undefined)).toMatch(/budget of \$1\.0000 is spent/);
    expect(budgetStop(0.9, 1, 0.2)).toMatch(/expected to cost \$0\.2000, and only \$0\.1000/);
  });
});

describe('router rules and learned tables read from a file', () => {
  it('reads complete rules and refuses a missing or malformed field by name', () => {
    expect(parseRouterRules(JSON.parse(JSON.stringify(RULES)))).toEqual(RULES);
    const { checkedLines: _dropped, ...missing } = RULES;
    expect(() => parseRouterRules(missing)).toThrow(/checkedLines must be an integer >= 0/);
    expect(() => parseRouterRules({ ...RULES, reviewedOnRisk: ['security', 'vibes'] })).toThrow(
      /reviewedOnRisk must list risk flags/,
    );
    expect(() => parseRouterRules({ ...RULES, reviewedWithoutTests: 'yes' })).toThrow(
      /reviewedWithoutTests must be true or false/,
    );
    const { escalateUntestedPass: _climb, ...noClimb } = RULES;
    expect(() => parseRouterRules(noClimb)).toThrow(/escalateUntestedPass must be true or false/);
    expect(() => parseRouterRules({ ...RULES, version: '' })).toThrow(
      /version must be a non-empty string/,
    );
    expect(() => parseRouterRules([])).toThrow(/not a JSON object/);
  });

  it('refuses a rules file with a field the router does not read, such as a misspelt threshold', () => {
    expect(() => parseRouterRules({ ...RULES, checkedLine: 900 })).toThrow(
      /unknown field\(s\) checkedLine/,
    );
    expect(() => parseRouterRules({ ...RULES, reviewedOnAmbiguity: 2, notes: 'x' })).toThrow(
      /unknown field\(s\) reviewedOnAmbiguity, notes/,
    );
  });

  it('holds router@1 as complete rules that route only a rule conflict or a removed safeguard to reviewed', () => {
    expect(parseRouterRules(JSON.parse(JSON.stringify(ROUTER_V1)))).toEqual(ROUTER_V1);
    const options = { rules: ROUTER_V1, maxRevisions: 3, qaAvailable: true };
    const strategyOf = (profile: Partial<TaskProfile>): Strategy =>
      route({ ...SMALL, ...profile }, options).strategy;
    expect(strategyOf({ hasVisibleTests: false })).toBe('direct');
    expect(strategyOf({ riskFlags: ['security', 'data-deletion', 'auth'] })).toBe('direct');
    expect(strategyOf({ riskFlags: ['conflicts-rule-doc'] })).toBe('reviewed');
    expect(strategyOf({ riskFlags: ['removes-safeguard'] })).toBe('reviewed');
    expect(strategyOf({ impactSize: 4 })).toBe('checked');
    expect(strategyOf({ ambiguity: 3 })).toBe('reviewed');
    expect(route({ ...SMALL, riskFlags: ['conflicts-rule-doc'] }, options).insert).toEqual({
      qa: false,
      planCritique: true,
      review: true,
    });
  });

  it('reads a learned table and refuses a bucket that names no strategy', () => {
    const learned = { version: 'router@2-learned', table: { 'small/plain/tested': 'direct' } };
    expect(parseLearnedTable(learned)).toEqual(learned);
    expect(() =>
      parseLearnedTable({ version: 'v', table: { 'small/plain/tested': 'yolo' } }),
    ).toThrow(/bucket small\/plain\/tested names no strategy/);
    expect(() => parseLearnedTable({ version: 'v' })).toThrow(/table: not a JSON object/);
  });
});
