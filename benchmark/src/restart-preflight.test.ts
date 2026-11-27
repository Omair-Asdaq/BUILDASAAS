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

  it('reports the fit honestly against the shared ledger: fits iff projected <= cap, and names the cap', () => {
    const { artifact } = runPreflight();
    const plan = artifact as Preflight & {
      caps: {
        fit: Record<
          string,
          {
            fits: boolean;
            worstCaseUsd: number;
            headroomUsd: number;
            spentUsd: number;
            projectedTotalUsd: number;
            freshPass: { fits: boolean; headroomUsd: number; spentUsd: number };
          }
        >;
        chosenPassCapUsd: number | null;
        freshPassCapUsd: number | null;
        needsFreshPass: boolean;
      };
    };
    // The invariant the fit must satisfy, for both recorded caps and both readings — never hard-coded to
    // today's ledger, which moves as campaigns run.
    for (const cap of ['3.1', '12.56']) {
      const entry = plan.caps.fit[cap];
      expect(entry, cap).toBeDefined();
      expect(entry?.fits, cap).toBe((entry?.spentUsd ?? Infinity) + (entry?.worstCaseUsd ?? Infinity) <= Number(cap));
      // A fresh pass has spent nothing, so it fits iff the worst case alone is within the cap.
      expect(entry?.freshPass.spentUsd, cap).toBe(0);
      expect(entry?.freshPass.fits, cap).toBe((entry?.worstCaseUsd ?? Infinity) <= Number(cap));
    }
    // The chosen cap is one that fits both readings; the fresh-pass cap is one that fits a fresh pass.
    if (plan.caps.chosenPassCapUsd !== null) {
      expect(plan.caps.fit[String(plan.caps.chosenPassCapUsd)]?.fits).toBe(true);
      expect(plan.caps.needsFreshPass).toBe(false);
    } else {
      expect(plan.caps.needsFreshPass).toBe(true);
    }
    // The ceiling is tasks × routes × cap, the enforced worst case.
    expect(plan.modeledIncrementalCostUsd.ceilingUsd).toBeCloseTo(plan.scope.tasks * 2 * 0.115, 5);
  });

  it('the full 52-task scope fits the $12.56 cap on a fresh pass, and does not raise any cap', () => {
    const { status, stdout, artifact } = runPreflight({ RESTART_SCOPE: 'full' });
    expect(status, stdout).toBe(0);
    const plan = artifact as Preflight & {
      caps: {
        worstCaseUsd: number;
        fit: Record<string, { fits: boolean; freshPass: { fits: boolean } }>;
        chosenPassCapUsd: number | null;
        freshPassCapUsd: number | null;
        needsFreshPass: boolean;
        unchanged: string;
        recordedPassCapsUsd: number[];
      };
    };
    expect(plan.scope.tasks).toBe(52);
    // 52 × 2 routes × $0.115 = $11.96.
    expect(plan.caps.worstCaseUsd).toBeCloseTo(11.96, 6);
    // The $12.56 cap covers it on a fresh pass; the $3.10 cap cannot.
    expect(plan.caps.fit['3.1']?.freshPass.fits).toBe(false);
    expect(plan.caps.fit['12.56']?.freshPass.fits).toBe(true);
    expect(plan.caps.freshPassCapUsd).toBe(12.56);
    // The caps themselves are unchanged — the plan lists the recorded caps and says they are never changed.
    expect(plan.caps.recordedPassCapsUsd).toEqual([3.1, 12.56]);
    expect(plan.caps.unchanged).toMatch(/never changed/u);
  });

  it('refuses a scope name it does not know rather than guessing', () => {
    const { status, stdout } = runPreflight({ RESTART_SCOPE: 'everything' });
    expect(status).not.toBe(0);
    expect(stdout).toMatch(/RESTART_SCOPE/u);
  });
});
