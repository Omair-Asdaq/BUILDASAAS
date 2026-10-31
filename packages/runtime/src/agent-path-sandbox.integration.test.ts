import { spawn } from 'node:child_process';

import { PolicyEngine } from '@buildasaas/policy';
import { Tracer } from '@buildasaas/observability';
import type { Span } from '@buildasaas/observability';
import { DockerSandboxRunner } from '@buildasaas/sandbox';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildAgentPath } from './agent-path.js';
import type { AcceptancePort, CheckResult, PathModel, WorkspacePort } from './agent-path.js';
import { StageOutcome } from './stage-outcome.js';
import type { Authorizer } from './types.js';

/**
 * The agent path's tester, run inside the real Docker sandbox.
 *
 * The unit suite proves the logic with a fake runner; this leg proves the **sandbox is really
 * there** — the checks execute in a container and a non-zero exit is a failure. It is gated on
 * Docker, not on the services, and declares that gate so `verify:db` names why it did not run
 * rather than counting a skip as a pass.
 */
// verify-db:requires SANDBOX_DOCKER=1 — the dedicated Docker CI job sets this; the default run
// gates it off and says so.
const enabled = process.env.SANDBOX_DOCKER === '1';
const IMAGE = 'alpine:3';

class FakeWorkspace implements WorkspacePort {
  list(): Promise<string[]> {
    return Promise.resolve([]);
  }
  read(): Promise<string | null> {
    return Promise.resolve(null);
  }
  write(): Promise<void> {
    return Promise.resolve();
  }
  snapshot(): Promise<void> {
    return Promise.resolve();
  }
  restore(): Promise<void> {
    return Promise.resolve();
  }
}

const unusedModel: PathModel = {
  complete: () => Promise.resolve({ text: '', provider: 'fake', model: 'fake-1', cached: false, finishReason: null }),
};

/** The acceptance leg, run in the same container as the checks (or reported skipped when unset). */
class SandboxAcceptance implements AcceptancePort {
  constructor(
    private readonly runner: DockerSandboxRunner,
    private readonly policy: Authorizer,
    private readonly command: readonly string[] | null,
  ) {}

  async results(): Promise<readonly CheckResult[]> {
    if (this.command === null) {
      return [{ name: 'acceptance', status: 'skipped', detail: 'no acceptance suite configured' }];
    }
    // The acceptance leg runs a command in the sandbox exactly like a configured check, so it goes
    // through the same `sandbox_exec` authorization — otherwise a deployment could gate the checks but
    // let the acceptance suite run a command the policy never allowed.
    const decision = this.policy.authorize({
      actor: 'agent-path-sandbox',
      action: 'sandbox_exec',
      resource: 'sandbox:acceptance',
      context: { trustLabel: 'untrusted' },
    });
    if (decision.result !== 'allow') {
      return [
        {
          name: 'acceptance:export',
          status: 'failed',
          detail: `policy ${decision.result} for sandbox_exec on sandbox:acceptance — ${decision.reason}`,
        },
      ];
    }
    const result = await this.runner.run({ image: IMAGE, command: [...this.command] });
    return [
      result.exitCode === 0
        ? { name: 'acceptance:export', status: 'passed', detail: result.stdout.trim() || 'ok' }
        : {
            name: 'acceptance:export',
            status: 'failed',
            detail: result.stderr.trim() || `exited ${result.exitCode}`,
          },
    ];
  }
}

function span(): Span {
  return new Tracer().startTrace('agent-path-sandbox').root('stage');
}

describe.skipIf(!enabled)('agent path tester in the docker sandbox', () => {
  const runner = new DockerSandboxRunner();
  // Shared by the path's checks and the acceptance port, so both authorize against the same policy.
  const policy = new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec', 'model_call'] });

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('docker', ['pull', IMAGE], { stdio: 'ignore' });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`docker pull failed (exit ${code ?? -1})`));
        }
      });
    });
  }, 300_000);

  afterAll(() => {
    // Nothing to clean up: every container is `--rm`.
  });

  function path(acceptance: AcceptancePort, checkExit: number) {
    return buildAgentPath({
      coder: { family: 'family-a', tier: 'L', model: unusedModel },
      reviewer: { family: 'family-b', tier: 'L', model: unusedModel },
      policy,
      workspace: new FakeWorkspace(),
      runner,
      acceptance,
      config: {
        image: IMAGE,
        checks: [{ name: 'smoke', command: ['sh', '-c', `exit ${String(checkExit)}`] }],
        maxRevisions: 1,
      },
      runId: 'run-sandbox',
      actor: 'agent-path-sandbox',
      spec: 'the smoke check must run in the sandbox',
    });
  }

  const acceptanceOk = (): AcceptancePort => new SandboxAcceptance(runner, policy, ['sh', '-c', 'echo acceptance-ok']);

  it('passes the test stage when the containerised check exits zero', async () => {
    const { handlers } = path(acceptanceOk(), 0);
    const result = await handlers.test.run({ runId: 'run-sandbox', stageKey: 'test', params: {}, span: span() });
    expect(result.detail).toContain('2 check(s) passed');
  }, 120_000);

  it('fails the test stage when the containerised check exits non-zero', async () => {
    const { handlers } = path(acceptanceOk(), 7);
    const error = await handlers.test
      .run({ runId: 'run-sandbox', stageKey: 'test', params: {}, span: span() })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StageOutcome);
    expect((error as StageOutcome).outcome).toBe('failed');
  }, 120_000);

  it('never counts a skipped acceptance case as a pass', async () => {
    const { handlers } = path(new SandboxAcceptance(runner, policy, null), 0);
    const error = await handlers.test
      .run({ runId: 'run-sandbox', stageKey: 'test', params: {}, span: span() })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StageOutcome);
    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/skip is not a pass/);
  }, 120_000);
});
