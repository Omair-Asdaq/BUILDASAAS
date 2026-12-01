import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { decideCapstone } from './capstone-live.js';

/**
 * The campaign preflight and the dev-campaign plan are gates the proposal's evaluation depends on. Each
 * runs the real script against the compiled model and reads back the artifact it writes, so a regression
 * (a dropped arm, a ceiling that stops being additive, a gate that stops failing closed) is caught here.
 *
 * Both scripts honour an output override, pointed at a temp directory, so this test never touches the
 * tracked evidence artifacts under docs/evidence.
 */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CORPUS = resolve(BENCHMARK_ROOT, 'semester');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/**
 * A copy of the corpus laid out the way an *unfrozen* campaign expects to find it: the two files the
 * preflight reads, and no freeze marker. The preflight's freeze assertions used to run against the
 * real corpus, which is frozen deliberately (the 99-task test split has been run), so they failed on
 * every clean checkout. Copying the corpus shape here keeps the gate's assertions honest without
 * weakening them.
 */
function unfrozenCorpus(): string {
  const dir = tempDir('campaign-corpus-');
  for (const name of ['split.json', 'checksums.json']) {
    copyFileSync(join(CORPUS, name), join(dir, name));
  }
  return dir;
}

/**
 * A final freeze recording the corpus's own checksums and split, which is what the adaptation gate
 * requires before it opens. Derived with the real `buildAdaptationFreeze` rather than hand-built, so
 * its internal hash matches what `authoriseSemesterTest` recomputes; written per test so the preflight
 * does not depend on a local `benchmark/.out/adapt-final-151/freeze.json`.
 */
async function finalFreezeFor(dir: string): Promise<string> {
  const read = (name: string): string => readFileSync(join(dir, name), 'utf8');
  const { canonicalJson, sha256 } = await import('../dist/hash.js');
  const { buildAdaptationFreeze } = await import('../dist/adaptation.js');
  const dev = (JSON.parse(read('split.json')) as { dev: string[] }).dev;
  const freeze = buildAdaptationFreeze({
    at: '2026-01-01T00:00:00.000Z',
    prompts: { 'test-stub': sha256('test') },
    lessons: [],
    routes: [],
    tasks: [...dev].sort().join(','),
    checksums: sha256(canonicalJson(JSON.parse(read('checksums.json')))),
    split: sha256(canonicalJson(JSON.parse(read('split.json')))),
    configs: {},
    acceptance: {},
    memorySnapshot: sha256('none'),
    policy: sha256('none'),
    // Recorded dev evidence, not the offline preflight: the gate refuses a preflight freeze.
    evidence: { source: 'campaign-gates.test.ts: a stated dev-evidence record' },
  });
  const path = join(dir, 'final-freeze.json');
  writeFileSync(path, JSON.stringify(freeze));
  return path;
}

function runScript(
  script: string,
  envName: string,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; artifact: unknown } {
  const dir = tempDir('campaign-');
  const out = join(dir, 'out.json');
  const result = spawnSync(process.execPath, [resolve(BENCHMARK_ROOT, 'semester', script)], {
    cwd: BENCHMARK_ROOT,
    encoding: 'utf8',
    env: { ...process.env, [envName]: out, ...extraEnv },
  });
  return {
    status: result.status,
    stdout: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    artifact: JSON.parse(readFileSync(out, 'utf8')),
  };
}

const EVID = resolve(BENCHMARK_ROOT, '..', 'docs', 'evidence', 'semester-2026-11-25');
const PENDING_LIVE_RUN = resolve(EVID, 'capstone-live-real-2', 'runs', 'capstone-1795642500377-a8a82ecc');
const DECIDED_LIVE_RUN = resolve(EVID, 'capstone-live-real-3', 'runs', 'capstone-1795642776757-a0cfdbab');
const LEDGER = resolve(BENCHMARK_ROOT, '.out', 'live-pass.json');

describe('the campaign preflight proves seven arms and fail-closed gates', () => {
  it('exits zero and records seven arms with a re-derived route count', async () => {
    const corpus = unfrozenCorpus();
    const { status, stdout, artifact } = runScript('campaign-preflight.mjs', 'CAMPAIGN_PREFLIGHT_OUT', {
      CAMPAIGN_CORPUS: corpus,
      CAMPAIGN_FREEZE: await finalFreezeFor(corpus),
    });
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

interface Packet {
  ok: boolean;
  problems: string[];
  state: 'pending' | 'decided' | 'inconsistent';
  run: { phase: string; mode: string; redeployed: boolean; lessonRetrieved: boolean };
  approval: {
    id: string;
    outcome: unknown;
    decidedBy: string;
    durableOutcome: unknown;
    durableActor: string | null;
    requiredRoles: string[];
  };
  images: { repaired: { buildSignatureVerified: boolean } };
  destination: { safeLocal: boolean; serverBindsLoopback: boolean; serverBindsWildcard: boolean };
  additionalCostCeiling: { providerSpendUsd: number };
  commands: { state: string; decideApproved?: string; decideRefused?: string; resume: string };
  guardrails: {
    noApprovalFabricated: boolean;
    noResumePerformed: boolean;
    loopbackOnly: boolean;
    buildSignatureVerified: boolean;
    decisionMatchesRun: boolean;
  };
}

describe('the approval packet represents both a pending and a decided run', () => {
  // Both runs are committed evidence, but the pass ledger the packet reconciles against lives under
  // benchmark/.out (gitignored), and the repaired build-context/image.iid is untracked (its path is long).
  // On a clean checkout without either, these read-only checks are skipped, not faked: the packet itself
  // refuses (fail-closed) when an input is missing, so a skip here is the honest outcome.
  const haveBuildContext = (dir: string): boolean => existsSync(join(dir, 'build-context'));
  const haveInputs =
    existsSync(LEDGER) &&
    existsSync(join(DECIDED_LIVE_RUN, 'state.json')) &&
    existsSync(join(PENDING_LIVE_RUN, 'state.json')) &&
    haveBuildContext(DECIDED_LIVE_RUN) &&
    haveBuildContext(PENDING_LIVE_RUN);

  it.skipIf(!haveInputs)('confirms the pending live run and offers the decision, without deciding it', () => {
    const { status, stdout, artifact } = runScript('approval-packet.mjs', 'APPROVAL_PACKET_OUT', {
      APPROVAL_RUN_DIR: PENDING_LIVE_RUN,
    });
    expect(status, stdout).toBe(0);
    const packet = artifact as Packet;
    expect(packet.ok).toBe(true);
    expect(packet.state).toBe('pending');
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
    // A pending packet offers the decide commands; the resume path calls no provider, so spend is zero.
    expect(packet.commands.state).toBe('pending');
    expect(packet.commands.decideApproved).toMatch(/capstone-decide/u);
    expect(packet.additionalCostCeiling.providerSpendUsd).toBe(0);
  });

  it.skipIf(!haveInputs)('records the decided live run honestly and refuses to offer a second decision', () => {
    const { status, stdout, artifact } = runScript('approval-packet.mjs', 'APPROVAL_PACKET_OUT', {
      APPROVAL_RUN_DIR: DECIDED_LIVE_RUN,
    });
    expect(status, stdout).toBe(0);
    const packet = artifact as Packet;
    expect(packet.ok).toBe(true);
    expect(packet.state).toBe('decided');
    expect(packet.run.mode).toBe('live');
    expect(packet.run.phase).toBe('completed');
    // The state and the durable record agree on a real, owner-approved decision.
    expect(packet.approval.outcome).toBe('approved');
    expect(packet.approval.durableOutcome).toBe('approved');
    expect(packet.approval.durableActor).toBe('owner@local');
    expect(packet.approval.requiredRoles).toContain('owner');
    expect(packet.run.redeployed).toBe(true);
    expect(packet.run.lessonRetrieved).toBe(true);
    expect(packet.images.repaired.buildSignatureVerified).toBe(true);
    // The decision matches where the run went; the packet offers no second decision.
    expect(packet.guardrails.decisionMatchesRun).toBe(true);
    expect(packet.guardrails.loopbackOnly).toBe(true);
    expect(packet.commands.state).toBe('decided');
    expect(packet.commands.decideApproved).toBeUndefined();
    expect(packet.commands.decideRefused).toMatch(/already decided/u);
    expect(packet.additionalCostCeiling.providerSpendUsd).toBe(0);
  });

  it.skipIf(!haveInputs)('refuses a run whose real state contradicts the state a reader was told to expect', () => {
    // The decided run is consistent with itself; pinning `pending` must still refuse it, so a reader who
    // is told to expect a pending approval can never be handed a completed one as if it were actionable.
    const { status, stdout, artifact } = runScript('approval-packet.mjs', 'APPROVAL_PACKET_OUT', {
      APPROVAL_RUN_DIR: DECIDED_LIVE_RUN,
      APPROVAL_EXPECTED: 'pending',
    });
    expect(status, stdout).toBe(1);
    const packet = artifact as Packet;
    expect(packet.ok).toBe(false);
    expect(packet.problems.join(' ')).toMatch(/APPROVAL_EXPECTED pins pending/u);
  });

  /**
   * The packet's `decided` state is evidence, not just a report: the action gate behind it must refuse a
   * second decision on the very record it read. This copies the decided run's `state.json` and
   * `approvals.json` into a temp directory — never touching the committed record — and calls the real
   * `decideCapstone` channel. A second decision is refused; the temp record's first decision stands.
   */
  it.skipIf(!existsSync(join(DECIDED_LIVE_RUN, 'state.json')))(
    'the decision channel refuses a second decision on an already-decided run',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'capstone-gate-'));
      dirs.push(dir);
      const approvalsCopy = JSON.parse(readFileSync(join(DECIDED_LIVE_RUN, 'approvals.json'), 'utf8')) as unknown[];
      const stateCopy = JSON.parse(readFileSync(join(DECIDED_LIVE_RUN, 'state.json'), 'utf8')) as {
        workDir: string;
      };
      // The run dir the store reads from is the copy, so the real approvals.json is untouched.
      stateCopy.workDir = dir;
      writeFileSync(join(dir, 'state.json'), JSON.stringify(stateCopy), 'utf8');
      writeFileSync(join(dir, 'approvals.json'), JSON.stringify(approvalsCopy), 'utf8');

      const first = approvalsCopy[0] as { id: string; outcome: string; actor: string };
      expect(first.outcome).toBe('approved');
      expect(() =>
        decideCapstone({
          workDir: dir,
          actor: 'owner@local',
          outcome: 'denied',
          rationale: 'a second, contradictory decision must be refused',
        }),
      ).toThrow(/already decided/u);
      // The copy still holds the original decision.
      const after = JSON.parse(readFileSync(join(dir, 'approvals.json'), 'utf8')) as { outcome: string }[];
      expect(after[0]?.outcome).toBe('approved');
    },
  );
});
