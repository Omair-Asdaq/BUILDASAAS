import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

/**
 * The development-only restart preflight is a plan, not a run. It must enumerate the affected dev tasks
 * from the split, size a bounded budget step from the recorded rows, and refuse to claim the restart fits
 * a cap it does not — while running nothing and changing no cap. This test runs the real script against
 * the compiled model and reads the artifact it writes, so a regression (a dropped scope, a budget that
 * silently raises the monetary cap, a fit that lies) fails here.
 */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = resolve(BENCHMARK_ROOT, 'semester', 'restart-preflight.mjs');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The spend the tests state for themselves: enough that a full 52-task scope ($11.96 worst case)
 * cannot fit under the $12.56 pass cap, and small enough that one 5-task set can.
 */
const TEST_LEDGER_SPENT_USD = 0.9;
const TEST_LEDGER_RUNS = 12;

function runPreflight(env: Record<string, string> = {}): {
  status: number | null;
  stdout: string;
  artifact: unknown;
} {
  const dir = mkdtempSync(join(tmpdir(), 'restart-preflight-'));
  dirs.push(dir);
  const out = join(dir, 'RESTART-PREFLIGHT.json');
  // Spend this test states for itself. Without it the plan would be fitted against whatever this
  // machine has actually spent, so the suite would pass or fail by how much it had been used and the
  // "does not fit" and "fits" cases below could never both hold.
  const ledger = join(dir, 'live-pass.json');
  writeFileSync(ledger, JSON.stringify({ spentUsd: TEST_LEDGER_SPENT_USD, runs: TEST_LEDGER_RUNS }));
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: BENCHMARK_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      RESTART_PREFLIGHT_OUT: out,
      RESTART_LEDGER: ledger,
      ...env,
    },
  });
  return {
    status: result.status,
    stdout: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    // A refusal exits before writing, so the artifact may be absent; that is a refusal, not a malformed run.
    artifact: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null,
  };
}

interface BatchPlan {
  cap: number;
  order: string[];
  batches: {
    order: number;
    set: string;
    tasks: number;
    taskIds: string[];
    status: 'fits' | 'refused' | 'not-reached';
    fit: { fits: boolean; spentUsd: number; worstCaseUsd: number; projectedTotalUsd: number };
  }[];
  batchesThatFit: number;
  batchesTotal: number;
  coveredTasks: number;
  scopeTasks: number;
  firstRefusal: string | null;
}

interface Preflight {
  ok: boolean;
  readyToRun: boolean;
  scope: {
    tasks: number;
    sets: string[];
    configurationId: string;
    routesPerRun: number;
    taskIds: string[];
    checks: Record<string, { name: string; image: string; command: string[] }[]>;
  };
  routes: { coder: { model: string; family: string }; reviewer: { model: string; family: string } };
  budget: {
    completionMultiplier: number;
    recordedBaseline: { perRunTokenBudget: number; perCompletionMaxTokens: number; requestTimeoutMs: number };
    operative: { perRunTokenBudget: number; perCompletionMaxTokens: number; requestTimeoutMs: number };
    worstMeasuredUsage: { totalTokens: number; taskId: string };
    singleCallCostUsd: { operativeMaxTokens: number; routeCapUsd: number };
  };
  caps: {
    routeCapUsd: number;
    unchanged: string;
    noReset: string;
    fits: boolean;
    chosenPassCapUsd: number | null;
    ledger: { spentUsd: number; runs: number };
    batches: BatchPlan | null;
  };
  modeledIncrementalCostUsd: { fromMeasuredAverage: number; ceilingUsd: number };
  commands: { liveRun: string; preflight: string };
}

describe('the development-only restart preflight', () => {
  it('plans the affected dev scope, a bounded budget step, and a fit against the recorded caps', () => {
    const { status, stdout, artifact } = runPreflight();
    expect(status, stdout).toBe(0);
    const plan = artifact as Preflight;
    expect(plan.ok).toBe(true);
    // It is a plan, never a run.
    expect(plan.readyToRun).toBe(false);
    // The affected sets, from the split, not a hand-typed list.
    expect(plan.scope.sets.sort()).toEqual(['semester-python-bugfix', 'semester-research']);
    expect(plan.scope.tasks).toBe(plan.scope.taskIds.length);
    expect(plan.scope.tasks).toBeGreaterThan(0);
    // Prospective C-revised = adaptive D, two capped routes.
    expect(plan.scope.configurationId).toBe('D');
    expect(plan.scope.routesPerRun).toBe(2);
    // The Python set's check runs in the Python image; the research set's is the acceptance answer check;
    // neither uses the TypeScript check.mjs that blocked the candidates.
    expect(plan.scope.checks['semester-python-bugfix']?.[0]?.image).toBe('python:3.11-slim');
    expect(plan.scope.checks['semester-research']?.[0]?.name).toBe('research-answer');
    for (const checks of Object.values(plan.scope.checks)) {
      for (const check of checks) {
        expect(check.command.join(' ')).not.toContain('/opt/acceptance/check.mjs');
      }
    }
    // The recorded routes: DeepSeek coder, an independent GLM reviewer family.
    expect(plan.routes.coder.model).toBe('deepseek/deepseek-v4.1-flash');
    expect(plan.routes.reviewer.model).toBe('z-ai/glm-5.3-flash');
    expect(plan.routes.reviewer.family).not.toBe(plan.routes.coder.family);
    // The operative per-run budget is HELD at 800000, not stepped; only the completion ceiling steps.
    expect(plan.budget.completionMultiplier).toBe(1.5);
    expect(plan.budget.operative.perRunTokenBudget).toBe(800_000);
    expect(plan.budget.operative.perRunTokenBudget).toBe(plan.budget.recordedBaseline.perRunTokenBudget);
    expect(plan.budget.operative.perCompletionMaxTokens).toBeGreaterThan(plan.budget.recordedBaseline.perCompletionMaxTokens);
    expect(plan.budget.operative.requestTimeoutMs).toBe(600_000);
    // The worst measured run is the largest row, not a guess.
    expect(plan.budget.worstMeasuredUsage.totalTokens).toBeGreaterThan(0);
    // The monetary caps are read, never changed; the plan says so. It also states the no-reset rule.
    expect(plan.caps.routeCapUsd).toBeCloseTo(0.115, 6);
    expect(plan.caps.unchanged).toMatch(/never changed/u);
    expect(plan.caps.noReset).toMatch(/never reset/u);
    // The live command is a separate, explicit action with --confirm-live.
    expect(plan.commands.liveRun).toContain('--confirm-live');
    expect(plan.commands.preflight).toContain('restart-preflight.mjs');
  });

  it('reports the fit honestly against the REAL ledger: fits iff spent + worst case <= cap, and no reset', () => {
    const { artifact } = runPreflight();
    const plan = artifact as Preflight & {
      caps: {
        fit: Record<string, { fits: boolean; worstCaseUsd: number; spentUsd: number; projectedTotalUsd: number }>;
        chosenPassCapUsd: number | null;
      };
    };
    // The invariant: one reading per cap, against the ledger on disk. There is no fresh-pass reading.
    for (const cap of ['3.1', '12.56']) {
      const entry = plan.caps.fit[cap];
      expect(entry, cap).toBeDefined();
      expect(entry?.fits, cap).toBe((entry?.spentUsd ?? Infinity) + (entry?.worstCaseUsd ?? Infinity) <= Number(cap));
      // The spent figure is the ledger's own, not zero: a reset would show up as `0` here.
      expect(entry?.spentUsd, cap).toBe(plan.caps.fit['3.1']?.spentUsd);
    }
    // The chosen cap is the smallest recorded cap the real ledger fits under; null when no cap fits.
    if (plan.caps.chosenPassCapUsd !== null) {
      expect(plan.caps.fit[String(plan.caps.chosenPassCapUsd)]?.fits).toBe(true);
    }
    // The ceiling is tasks × routes × cap, the enforced worst case.
    expect(plan.modeledIncrementalCostUsd.ceilingUsd).toBeCloseTo(plan.scope.tasks * 2 * 0.115, 5);
  });

  it('the full 52-task scope does NOT fit the real ledger, so it is modeled as sequential batches', () => {
    const { status, stdout, artifact } = runPreflight({ RESTART_SCOPE: 'full' });
    expect(status, stdout).toBe(0);
    const plan = artifact as Preflight & {
      caps: {
        worstCaseUsd: number;
        fit: Record<string, { fits: boolean; spentUsd: number }>;
        chosenPassCapUsd: number | null;
        fits: boolean;
        batches: BatchPlan | null;
        unchanged: string;
        recordedPassCapsUsd: number[];
      };
    };
    expect(plan.scope.tasks).toBe(52);
    // 52 × 2 routes × $0.115 = $11.96 against a non-zero ledger: no recorded cap covers it in one pass.
    expect(plan.caps.worstCaseUsd).toBeCloseTo(11.96, 6);
    expect(plan.caps.fit['12.56']?.spentUsd).toBeGreaterThan(0);
    expect(plan.caps.fits).toBe(false);
    expect(plan.caps.chosenPassCapUsd).toBeNull();
    // The caps themselves are unchanged — the plan lists the recorded caps and says they are never changed.
    expect(plan.caps.recordedPassCapsUsd).toEqual([3.1, 12.56]);
    expect(plan.caps.unchanged).toMatch(/never changed/u);

    // The batching model: disjoint sets covering the whole scope, in a fixed order, stopping at the first
    // batch that does not fit. It never assumes a later batch is cheaper than its own worst case.
    const batches = plan.caps.batches;
    expect(batches).not.toBeNull();
    if (batches === null) {
      return;
    }
    const cap = batches.cap;
    const order = batches.order;
    expect(new Set(order).size).toBe(order.length);
    // The batches are disjoint and cover exactly the scope's tasks.
    const ids = batches.batches.flatMap((batch) => batch.taskIds);
    expect(ids.length).toBe(52);
    expect(new Set(ids).size).toBe(52);
    expect(new Set(ids)).toEqual(new Set(plan.scope.taskIds));
    // Each batch's fit is spent + worst case <= the cap (the chosen cap is null, so it uses $12.56).
    for (const batch of batches.batches) {
      expect(batch.fit.fits).toBe(batch.fit.spentUsd + batch.fit.worstCaseUsd <= cap);
    }
    // Once a batch is refused, everything after it is `not-reached`.
    const firstRefusedAt = batches.batches.findIndex((batch) => batch.status === 'refused');
    if (firstRefusedAt >= 0) {
      for (const later of batches.batches.slice(firstRefusedAt + 1)) {
        expect(later.status).toBe('not-reached');
      }
      expect(batches.firstRefusal).toBe(batches.batches[firstRefusedAt]?.set);
    }
  });

  it('a per-set batch scope is a clean subset and fits the real ledger on its own', () => {
    const { status, stdout, artifact } = runPreflight({ RESTART_SCOPE: 'sets', RESTART_SETS: 'semester-research' });
    expect(status, stdout).toBe(0);
    const plan = artifact as Preflight;
    expect(plan.scope.sets).toEqual(['semester-research']);
    // The batch's five research tasks, and no others.
    expect(plan.scope.tasks).toBe(5);
    expect(plan.scope.taskIds.every((id) => id.startsWith('r'))).toBe(true);
    // With no batching needed, the batch plan is null.
    expect(plan.caps.batches).toBeNull();
  });

  it('honours the dependency-complete Python image override and the low coder effort the launcher sets', () => {
    const { status, stdout, artifact } = runPreflight({
      RESTART_SCOPE: 'sets',
      RESTART_SETS: 'semester-python-bugfix',
      LIVE_PYTHON_ACCEPTANCE_IMAGE: 'buildasaas-semester-python:3.12',
      MODEL_REASONING_EFFORT: 'low',
    });
    expect(status, stdout).toBe(0);
    const plan = artifact as Preflight & {
      remediations: {
        interpreters: { taskId: string; image: string }[];
        reasoningEffort: string | null;
      };
      routes: { pythonImage: string | null; coder: { reasoningEffort: string | null } };
    };
    // The check the executor builds for the set uses the same image the hidden suite is scored in.
    expect(plan.scope.checks['semester-python-bugfix']?.[0]?.image).toBe('buildasaas-semester-python:3.12');
    expect(plan.remediations.interpreters.length).toBe(13);
    expect(plan.remediations.interpreters.every((entry) => entry.image === 'buildasaas-semester-python:3.12')).toBe(true);
    expect(plan.remediations.reasoningEffort).toBe('low');
    expect(plan.routes.pythonImage).toBe('buildasaas-semester-python:3.12');
    expect(plan.routes.coder.reasoningEffort).toBe('low');
  });

  it('honours an explicit owner-approved route cap and costs the same cap the run uses', () => {
    const { status, stdout, artifact } = runPreflight({
      RESTART_SCOPE: 'sets',
      RESTART_SETS: 'semester-python-bugfix',
      RESTART_ROUTE_CAP_USD: '0.25',
    });
    expect(status, stdout).toBe(0);
    const plan = artifact as Preflight & { caps: { routeCapUsd: number; worstCaseUsd: number; fits: boolean } };
    expect(plan.caps.routeCapUsd).toBe(0.25);
    expect(plan.caps.worstCaseUsd).toBeCloseTo(13 * 2 * 0.25, 6);
    expect(plan.caps.fits).toBe(true);
  });

  it('a task filter selects exactly the named dev tasks and carries the ceiling override', () => {
    const { status, stdout, artifact } = runPreflight({
      RESTART_SCOPE: 'sets',
      RESTART_SETS: 'semester-python-bugfix',
      RESTART_TASKS: 'py36-pydantic-11223-nested-typevars,py37-pydantic-14021-pep695-mutual-generics',
      RESTART_MAX_TOKENS: '98304',
      RESTART_ROUTE_CAP_USD: '1.50',
      LIVE_PYTHON_ACCEPTANCE_IMAGE: 'buildasaas-semester-python:3.12',
    });
    expect(status, stdout).toBe(0);
    const plan = artifact as Preflight & {
      scope: { tasks: number; taskIds: string[]; sets: string[] };
      budget: { maxTokensOverride: number | null; operative: { perCompletionMaxTokens: number } };
      commands: { liveRun: string };
      caps: { routeCapUsd: number; worstCaseUsd: number; fits: boolean };
    };
    expect(plan.scope.tasks).toBe(2);
    expect(plan.scope.taskIds).toEqual([
      'py36-pydantic-11223-nested-typevars',
      'py37-pydantic-14021-pep695-mutual-generics',
    ]);
    expect(plan.scope.sets).toEqual(['semester-python-bugfix']);
    expect(plan.budget.maxTokensOverride).toBe(98304);
    expect(plan.budget.operative.perCompletionMaxTokens).toBe(98304);
    expect(plan.caps.routeCapUsd).toBe(1.5);
    expect(plan.caps.worstCaseUsd).toBeCloseTo(6, 6);
    expect(plan.caps.fits).toBe(true);
    expect(plan.commands.liveRun).toContain(
      '--tasks py36-pydantic-11223-nested-typevars,py37-pydantic-14021-pep695-mutual-generics',
    );
  });

  it('refuses a task filter that names a non-dev id', () => {
    const { status, stdout } = runPreflight({
      RESTART_SCOPE: 'sets',
      RESTART_SETS: 'semester-python-bugfix',
      RESTART_TASKS: 'not-a-task',
    });
    expect(status).not.toBe(0);
    expect(stdout).toMatch(/RESTART_TASKS/u);
  });

  it('refuses a sets scope with no sets, rather than guessing', () => {
    const { status, stdout } = runPreflight({ RESTART_SCOPE: 'sets', RESTART_SETS: '' });
    expect(status).not.toBe(0);
    expect(stdout).toMatch(/RESTART_SETS/u);
  });

  it('refuses a scope name it does not know rather than guessing', () => {
    const { status, stdout } = runPreflight({ RESTART_SCOPE: 'everything' });
    expect(status).not.toBe(0);
    expect(stdout).toMatch(/RESTART_SCOPE/u);
  });
});
