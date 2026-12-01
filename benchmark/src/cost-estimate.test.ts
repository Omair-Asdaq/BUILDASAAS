import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { CAMPAIGN_ARMS, REQUIRED_ABLATIONS } from './campaign-arms.js';

/**
 * The cost and throughput gate must model the **seven** configurations the proposal requires, not a
 * three-arm subset, and must emit actual, projected and ceiling separately. This runs the real script
 * against the compiled model and reads back the artifact it writes, so a regression to three arms (or a
 * ceiling that double-counts or drops an arm) fails here rather than only at review time.
 *
 * The gate writes to `COST_ESTIMATE_OUT`, which is pointed at a temp directory so this test never
 * touches the tracked `docs/evidence/.../COST-AND-THROUGHPUT.json`.
 */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = resolve(BENCHMARK_ROOT, 'semester', 'cost-estimate.mjs');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A ledger the test states for itself. The real one is local, gitignored run state, so a clean
 * checkout has none and the gate refuses — correctly, because "no ledger" must not read as "no spend".
 * Supplying one keeps that refusal intact while making the gate runnable anywhere.
 */
function statedLedger(dir: string): string {
  const path = join(dir, 'live-pass.json');
  writeFileSync(path, JSON.stringify({ spentUsd: 0.91424475, runs: 82 }));
  return path;
}

function runGate(): { status: number | null; stdout: string; artifact: unknown } {
  const dir = mkdtempSync(join(tmpdir(), 'cost-estimate-'));
  dirs.push(dir);
  const out = join(dir, 'COST-AND-THROUGHPUT.json');
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: BENCHMARK_ROOT,
    encoding: 'utf8',
    env: { ...process.env, COST_ESTIMATE_OUT: out, COST_ESTIMATE_LEDGER: statedLedger(dir) },
  });
  const stdout = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  // A refusal exits before writing, so read the artifact only if it exists: a bare ENOENT here would
  // hide the script's own reason, which is the thing worth reading.
  const artifact = existsSync(out) ? readFileSync(out, 'utf8') : 'null';
  return {
    status: result.status,
    stdout,
    artifact: JSON.parse(artifact),
  };
}

describe('the cost gate covers the seven-arm campaign', () => {
  it('runs, exits zero, and records all seven arms with their re-derived routes', () => {
    const { status, stdout, artifact } = runGate();
    expect(status, stdout).toBe(0);
    const report = artifact as {
      ok: boolean;
      inputs: { arms: { id: string; routesPerRun: number; configurationId: string }[]; totalRoutes: number };
      assumptions: Record<string, string>;
      actual: unknown;
      projected: unknown;
      ceiling: unknown;
    };
    expect(report.ok).toBe(true);
    expect(report.inputs.arms.map((arm) => arm.id)).toEqual(CAMPAIGN_ARMS.map((arm) => arm.id));
    expect(report.inputs.arms).toHaveLength(7);
    for (const id of REQUIRED_ABLATIONS) {
      expect(report.inputs.arms.some((arm) => arm.id === id)).toBe(true);
    }
    // The routes are re-derived from the resolver, not hard-coded by this test.
    for (const arm of report.inputs.arms) {
      const model = CAMPAIGN_ARMS.find((entry) => entry.id === arm.id);
      expect(arm.routesPerRun, arm.id).toBe(model?.routesPerRun);
      expect(arm.configurationId, arm.id).toBe(model?.configurationId);
    }
    expect(report.inputs.totalRoutes).toBe(CAMPAIGN_ARMS.reduce((sum, arm) => sum + arm.routesPerRun, 0));
  });

  it('keeps actual, projected and ceiling apart, with a named assumption for each', () => {
    const { artifact } = runGate();
    const report = artifact as {
      distinctions: Record<string, string>;
      assumptions: Record<string, string>;
      ceiling: { heldOut: { threeRepeats: { worstCaseUsd: number; perArm: unknown[]; fitsUnderRecordedPassCap: boolean } } };
    };
    expect(Object.keys(report.distinctions)).toEqual(
      expect.arrayContaining(['actual', 'ledger', 'projected', 'ceiling']),
    );
    expect(Object.keys(report.assumptions)).toEqual(
      expect.arrayContaining(['campaign', 'repeats', 'heldOutTasks', 'ablationBasis', 'additive']),
    );
    // Additive over the seven arms, and the recorded $2.00 pass cap cannot cover it.
    expect(report.ceiling.heldOut.threeRepeats.perArm).toHaveLength(7);
    expect(report.ceiling.heldOut.threeRepeats.fitsUnderRecordedPassCap).toBe(false);
  });

  it('attributes the shared pass ledger per scope rather than reconciling it to one scope', () => {
    // On a checkout with the gitignored ledger, the gate must not pretend the ledger equals the three
    // capstone attempts: it names each scope and reports any residual. Without the ledger it is an
    // absence, and the gate refuses instead of passing a hidden zero.
    const ledgerPath = join(BENCHMARK_ROOT, '.out', 'live-pass.json');
    const { artifact: raw } = runGate();
    const report = raw as {
      ok: boolean;
      problems: string[];
      passLedger: {
        present: boolean;
        ledger: { spentUsd: number; runs: number } | null;
        attributed: { spentUsd: number; runs: number };
        scopes: { id: string; runs: number; costUsd: number }[];
        unattributed: { spentUsd: number; runs: number };
        rule: string;
      };
    };
    // The gate is now given the ledger this test states (see `statedLedger`), so the "absent" arm is
    // asserted where it belongs — in its own case below, against a run with no ledger at all — rather
    // than by branching on whatever this machine happens to have spent.
    expect(report.passLedger.present).toBe(true);
    const capstone = report.passLedger.scopes.find((scope) => scope.id === 'capstone');
    // The capstone scope is exactly the three live attempts, not the whole ledger.
    expect(capstone?.runs).toBe(3);
    expect(capstone?.costUsd).toBeCloseTo(0.0069485, 7);
    // Every scope plus the residual equals the ledger, with no double count.
    const scopeRuns = report.passLedger.scopes.reduce((sum, scope) => sum + scope.runs, 0);
    expect(report.passLedger.attributed.runs).toBe(scopeRuns);
    expect(report.passLedger.attributed.runs + report.passLedger.unattributed.runs).toBe(
      report.passLedger.ledger?.runs,
    );
    expect(report.passLedger.rule).toMatch(/attributed per scope/u);
  });

  it('refuses to reconcile spend when there is no ledger, rather than reading it as zero', () => {
    // A checkout with no ledger: the gate must say so and fail, because "nothing spent" and "nothing
    // recorded" are different facts and only one of them is knowable here.
    const dir = mkdtempSync(join(tmpdir(), 'cost-estimate-absent-'));
    dirs.push(dir);
    const out = join(dir, 'COST-AND-THROUGHPUT.json');
    const result = spawnSync(process.execPath, [SCRIPT], {
      cwd: BENCHMARK_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        COST_ESTIMATE_OUT: out,
        COST_ESTIMATE_LEDGER: join(dir, 'no-such-ledger.json'),
      },
    });
    const report = JSON.parse(readFileSync(out, 'utf8')) as {
      ok: boolean;
      problems: string[];
      passLedger: { present: boolean };
    };
    expect(result.status, `${result.stdout ?? ''}${result.stderr ?? ''}`).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.passLedger.present).toBe(false);
    expect(report.problems.join(' ')).toMatch(/ledger is missing/u);
  });
});
