import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

function runPreflight(env: Record<string, string> = {}): {
  status: number | null;
  stdout: string;
  artifact: unknown;
} {
  const dir = mkdtempSync(join(tmpdir(), 'restart-preflight-'));
  dirs.push(dir);
  const out = join(dir, 'RESTART-PREFLIGHT.json');
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: BENCHMARK_ROOT,
    encoding: 'utf8',
    env: { ...process.env, RESTART_PREFLIGHT_OUT: out, ...env },
  });
  return {
    status: result.status,
    stdout: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    // A refusal exits before writing, so the artifact may be absent; that is a refusal, not a malformed run.
    artifact: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null,
  };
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
    multiplier: number;
    previous: { perRunTokenBudget: number; perCompletionMaxTokens: number };
    recommended: { perRunTokenBudget: number; perCompletionMaxTokens: number };
    worstMeasuredUsage: { totalTokens: number; taskId: string };
    singleCallCostUsd: { recommendedMaxTokens: number; routeCapUsd: number };
  };
  caps: { routeCapUsd: number; unchanged: string; fits: boolean; chosenPassCapUsd: number | null };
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
    // A bounded step on both the per-run budget and the per-completion ceiling, above the previous values.
    expect(plan.budget.multiplier).toBe(1.5);
    expect(plan.budget.recommended.perRunTokenBudget).toBeGreaterThan(plan.budget.previous.perRunTokenBudget);
    expect(plan.budget.recommended.perCompletionMaxTokens).toBeGreaterThan(plan.budget.previous.perCompletionMaxTokens);
    // The worst measured run is the largest row, not a guess.
    expect(plan.budget.worstMeasuredUsage.totalTokens).toBeGreaterThan(0);
    // The monetary caps are read, never changed; the plan says so.
    expect(plan.caps.routeCapUsd).toBeCloseTo(0.115, 6);
    expect(plan.caps.unchanged).toMatch(/never changed/u);
    // The live command is a separate, explicit action with --confirm-live.
    expect(plan.commands.liveRun).toContain('--confirm-live');
    expect(plan.commands.preflight).toContain('restart-preflight.mjs');
  });

  it('reports the fit honestly: the $3.10 cap cannot cover the affected scope, the $12.56 cap can', () => {
    const { artifact } = runPreflight();
    const plan = artifact as Preflight & {
      caps: { fit: Record<string, { fits: boolean; worstCaseUsd: number; headroomUsd: number }> };
    };
    // With the real ledger at $0.914…, the $3.10 recorded cap's $2.186 headroom is under the $4.14 worst
    // case; the $12.56 cap's headroom covers it. The plan must name the one that fits, not claim either.
    expect(plan.caps.fit['3.1']?.fits).toBe(false);
    expect(plan.caps.fit['12.56']?.fits).toBe(true);
    expect(plan.caps.chosenPassCapUsd).toBe(12.56);
    // The ceiling is tasks × routes × cap, the enforced worst case.
    expect(plan.modeledIncrementalCostUsd.ceilingUsd).toBeCloseTo(plan.scope.tasks * 2 * 0.115, 5);
  });

  it('refuses a scope name it does not know rather than guessing', () => {
    const { status, stdout } = runPreflight({ RESTART_SCOPE: 'everything' });
    expect(status).not.toBe(0);
    expect(stdout).toMatch(/RESTART_SCOPE/u);
  });
});
