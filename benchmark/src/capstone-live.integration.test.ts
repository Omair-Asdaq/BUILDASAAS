import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  decideCapstone,
  resumeCapstoneLive,
  runCapstoneLive,
  type CapstoneLiveState,
} from './capstone-live.js';
import type { LiveRoute } from './live-executor.js';

/**
 * The production capstone against a real Docker daemon: the image builder, the Compose provider, the
 * deployment service, durable approval state and knowledge retrieval. It is gated because it builds an
 * image and starts a container; the offline suite never needs a daemon.
 *
 * The model is the deterministic offline fake, and the approval is the labelled offline scripted
 * decision: this proves the *wiring*, not a model's repair quality. The live model path is the same
 * `ModelRepairAgent` with a real transport, exercised when the owner authorises a live capstone.
 */
const docker = process.env.CAPSTONE_DOCKER === '1';

function route(model: string, family: string): LiveRoute {
  return {
    provider: 'openai',
    model,
    family,
    apiKey: 'never-sent',
    baseUrl: 'https://capstone.invalid',
    inputPerMillion: 1,
    outputPerMillion: 2,
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(!docker)('capstone-live against real Docker Compose', () => {
  it(
    'builds an image, observes a benign failure, repairs it, records a durable approval, redeploys healthy and retrieves the lesson',
    async () => {
      const workDir = mkdtempSync(join(tmpdir(), 'capstone-live-docker-'));
      dirs.push(workDir);
      const report = await runCapstoneLive({
        workDir,
        brief: {
          projectId: 'capstone-invoice-api',
          productName: 'Invoice API',
          brief: 'A tiny HTTP service with a health route and a configured message.',
        },
        coder: route('capstone-offline-coder', 'offline-coder-family'),
        reviewer: route('capstone-offline-reviewer', 'offline-reviewer-family'),
        budget: { maxTokens: 10_000, capUsd: 0.01 },
        mode: 'offline',
        scriptedDecision: {
          actor: 'owner@local',
          outcome: 'approved',
          rationale: 'offline integration: labelled scripted decision',
        },
      });

      expect(report.reason).toBeNull();
      expect(report.ok).toBe(true);
      expect(report.state.phase).toBe('completed');
      expect(report.state.failureObserved).toBe(true);
      expect(report.state.healthyAfterRedeploy).toBe(true);
      expect(report.state.lessonRetrieved).toBe(true);
      // The desired, incident and repaired images all came from the real image builder.
      expect(report.state.images.desired?.digest).toMatch(/^[0-9a-f]{64}$/u);
      expect(report.state.images.broken?.digest).not.toBe(report.state.images.desired?.digest);
      expect(report.state.images.repaired?.digest).toMatch(/^[0-9a-f]{64}$/u);
      // The approval is durable on disk with the exact operation the deployment service read.
      const approvals = readFileSync(join(report.state.workDir, 'approvals.json'), 'utf8');
      expect(approvals).toContain('deploy web to staging');
      const persisted = JSON.parse(readFileSync(report.statePath, 'utf8')) as CapstoneLiveState;
      expect(persisted.lessonRetrieved).toBe(true);
      // No container from this project is left running.
      const listed = spawnSync(
        'docker',
        ['compose', '-f', join(report.state.workDir, 'compose.yml'), '-p', report.state.project, 'ps', '-q'],
        { encoding: 'utf8', env: { ...process.env, RELEASE_IMAGE: 'buildasaas-capstone/placeholder:unset' } },
      );
      expect((listed.stdout ?? '').trim()).toBe('');
    },
    300_000,
  );

  it(
    'stops at a pending approval, applies a separate human decision and resumes the redeploy',
    async () => {
      const workDir = mkdtempSync(join(tmpdir(), 'capstone-live-resume-'));
      dirs.push(workDir);
      const first = await runCapstoneLive({
        workDir,
        brief: {
          projectId: 'capstone-invoice-api',
          productName: 'Invoice API',
          brief: 'A tiny HTTP service with a health route and a configured message.',
        },
        coder: route('capstone-offline-coder', 'offline-coder-family'),
        reviewer: route('capstone-offline-reviewer', 'offline-reviewer-family'),
        budget: { maxTokens: 10_000, capUsd: 0.01 },
        mode: 'offline',
      });
      expect(first.state.phase).toBe('awaiting-approval');
      expect(first.state.approval?.outcome).toBeNull();
      expect(first.state.redeployed).toBe(false);

      // No decision yet: resume must not act.
      const untouched = await resumeCapstoneLive({ workDir: first.state.workDir });
      expect(untouched.state.phase).toBe('awaiting-approval');
      expect(untouched.reason).toMatch(/pending/u);

      // A human decision is written through the separate channel, then the run resumes.
      const decided = decideCapstone({
        workDir: first.state.workDir,
        actor: 'owner@local',
        outcome: 'approved',
        rationale: 'integration: reviewed the repair and its evidence',
      });
      expect(decided.outcome).toBe('approved');
      const resumed = await resumeCapstoneLive({ workDir: first.state.workDir });
      expect(resumed.ok).toBe(true);
      expect(resumed.state.phase).toBe('completed');
      expect(resumed.state.approval?.decidedBy).toBe('human');
      expect(resumed.state.redeployed).toBe(true);
      expect(resumed.state.lessonRetrieved).toBe(true);
    },
    300_000,
  );
});
