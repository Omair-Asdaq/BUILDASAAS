import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

/**
 * The campaign preflight and the dev-campaign plan are gates the proposal's evaluation depends on. Each
 * runs the real script against the compiled model and reads back the artifact it writes, so a regression
 * (a dropped arm, a ceiling that stops being additive, a gate that stops failing closed) is caught here.
 *
 * Both scripts honour an output override, pointed at a temp directory, so this test never touches the
 * tracked evidence artifacts under docs/evidence.
 */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runScript(script: string, envName: string): { status: number | null; stdout: string; artifact: unknown } {
  const dir = mkdtempSync(join(tmpdir(), 'campaign-'));
  dirs.push(dir);
  const out = join(dir, 'out.json');
  const result = spawnSync(process.execPath, [resolve(BENCHMARK_ROOT, 'semester', script)], {
    cwd: BENCHMARK_ROOT,
    encoding: 'utf8',
    env: { ...process.env, [envName]: out },
  });
  return {
    status: result.status,
    stdout: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    artifact: JSON.parse(readFileSync(out, 'utf8')),
  };
}

describe('the campaign preflight proves seven arms and fail-closed gates', () => {
  it('exits zero and records seven arms with a re-derived route count', () => {
    const { status, stdout, artifact } = runScript('campaign-preflight.mjs', 'CAMPAIGN_PREFLIGHT_OUT');
    expect(status, stdout).toBe(0);
    const report = artifact as {
      ok: boolean;
      campaign: { arms: { id: string; routesPerRun: number }[]; totalRoutes: number; heldOutTasks: number; repeats: number };
      ceiling: { perArm: unknown[]; worstCaseUsd: number };
      gates: {
        corpus: { frozen: boolean; refusedWithoutConfirmation: boolean; refusedWithoutMarker: boolean; refusedFewRepeats: boolean };
        adaptation: { refusedWithoutFreeze: boolean; refusedWrongOwner: boolean; refusedStaleCorpus: boolean; authorisedExact: boolean; readyForTest: boolean };
      };
    };
    expect(report.ok).toBe(true);
    expect(report.campaign.arms).toHaveLength(7);
    expect(report.campaign.heldOutTasks).toBe(99);
    expect(report.campaign.repeats).toBe(3);
    // The ceiling is additive over the seven arms.
    expect(report.ceiling.perArm).toHaveLength(7);
    // The corpus gate fails closed in each way.
    expect(report.gates.corpus).toMatchObject({
      frozen: false,
      refusedWithoutConfirmation: true,
      refusedWithoutMarker: true,
      refusedFewRepeats: true,
    });
    // The adaptation gate fails closed, then opens only on the exact freeze and owner hash.
    expect(report.gates.adaptation).toMatchObject({
      refusedWithoutFreeze: true,
      refusedWrongOwner: true,
      refusedStaleCorpus: true,
      authorisedExact: true,
      readyForTest: false,
    });
  });
});

describe('the dev campaign plan is reproducible and dev-only', () => {
  it('exits zero, is dev-only, not ready to run, and reports a precise spend for each size', () => {
    const { status, stdout, artifact } = runScript('dev-campaign.mjs', 'DEV_CAMPAIGN_OUT');
    expect(status, stdout).toBe(0);
    const report = artifact as {
      ok: boolean;
      readyToRun: boolean;
      campaign: { scope: string; tasks: number; arm: string };
      spend: { sizes: { id: string; fitsUnderRecordedPassCeiling: boolean; requiredPassCeilingUsd: number }[] };
      guardrails: string[];
    };
    expect(report.ok).toBe(true);
    expect(report.readyToRun).toBe(false);
    expect(report.campaign.scope).toBe('development only');
    expect(report.campaign.tasks).toBe(52);
    const pilot = report.spend.sizes.find((size) => size.id === 'pilot');
    const full = report.spend.sizes.find((size) => size.id === 'full');
    // The 12-task pilot fits the recorded cap; the full 52-task campaign does not and names its own budget.
    expect(pilot?.fitsUnderRecordedPassCeiling).toBe(true);
    expect(full?.fitsUnderRecordedPassCeiling).toBe(false);
    expect(full?.requiredPassCeilingUsd).toBeGreaterThan(3.1);
  });
});

describe('the approval packet verifies the pending live run without deciding it', () => {
  // The pending run is committed evidence, but the pass ledger it reconciles against lives under
  // benchmark/.out (gitignored). On a clean checkout without it, this read-only check is skipped, not
  // faked: the packet itself refuses when its inputs are missing.
  const ledger = resolve(BENCHMARK_ROOT, '.out', 'live-pass.json');
  const runState = resolve(
    BENCHMARK_ROOT,
    '..',
    'docs',
    'evidence',
    'semester-2026-11-25',
    'capstone-live-real-3',
    'runs',
    'capstone-1795642776757-a0cfdbab',
    'state.json',
  );
  it.skipIf(!existsSync(ledger) || !existsSync(runState))(
    'exits zero, confirms the repaired digest and loopback destination, and never fabricates a decision',
    () => {
    // This reads the one pending live run committed in this repository. It is a read-only check: the
    // packet must not approve, deny or resume anything.
    const { status, stdout, artifact } = runScript('approval-packet.mjs', 'APPROVAL_PACKET_OUT');
    expect(status, stdout).toBe(0);
    const packet = artifact as {
      ok: boolean;
      run: { phase: string; mode: string };
      approval: { id: string; outcome: unknown; decidedBy: string; requiredRoles: string[] };
      images: { repaired: { buildSignatureVerified: boolean } };
      destination: { safeLocal: boolean; serverBindsLoopback: boolean; serverBindsWildcard: boolean };
      additionalCostCeiling: { providerSpendUsd: number };
      guardrails: {
        noApprovalFabricated: boolean;
        noResumePerformed: boolean;
        loopbackOnly: boolean;
        buildSignatureVerified: boolean;
      };
    };
    expect(packet.ok).toBe(true);
    expect(packet.run.mode).toBe('live');
    expect(packet.run.phase).toBe('awaiting-approval');
    expect(packet.approval.outcome).toBeNull();
    expect(packet.approval.decidedBy).toBe('pending');
    expect(packet.approval.requiredRoles).toContain('owner');
    // The repaired digest names the digest that was actually built (verified against the image.iid).
    expect(packet.images.repaired.buildSignatureVerified).toBe(true);
    expect(packet.guardrails.buildSignatureVerified).toBe(true);
    // The destination is loopback-only and nothing was decided or resumed.
    expect(packet.destination).toMatchObject({ safeLocal: true, serverBindsLoopback: true, serverBindsWildcard: false });
    expect(packet.guardrails).toMatchObject({ noApprovalFabricated: true, noResumePerformed: true, loopbackOnly: true });
    // The resume path calls no provider: the additional spend it needs is zero.
    expect(packet.additionalCostCeiling.providerSpendUsd).toBe(0);
  });
});
