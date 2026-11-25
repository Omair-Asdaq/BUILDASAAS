import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BuiltImage, DeploymentRecord, ReleaseIdentity } from '@buildasaas/deployment';
import type { Transport } from '@buildasaas/model-gateway';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CapstonePolicy,
  FileApprovalStore,
  ModelReviewer,
  capstoneOfflineTransport,
  decideCapstone,
  resumeCapstoneLive,
  runCapstoneLive,
  type CapstoneDeploymentStack,
  type CapstoneLiveEntry,
  type CapstoneLiveState,
} from './capstone-live.js';
import type { LiveRoute } from './live-executor.js';

const budget = { maxTokens: 10_000, capUsd: 0.25 };
const now = (): number => 1_700_000_000_000;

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

const coder = route('capstone-coder', 'family-a');
const reviewer = route('capstone-reviewer', 'family-b');

interface FakeStackOptions {
  /** Make the repaired deploy unhealthy, so the recovery rollback path is exercised. */
  repairedUnhealthy?: boolean;
}

class FakeStack implements CapstoneDeploymentStack {
  readonly providerName = 'fake';
  readonly deployments: string[] = [];
  readonly built: BuiltImage[] = [];
  readonly rolledBack: string[] = [];
  private config = { port: 8080, message: 'capstone ok' };
  private readonly configByDigest = new Map<string, { port: number; message: string }>();
  private sequence = 0;

  constructor(private readonly options: FakeStackOptions = {}) {}

  build(input: { workspacePath: string }): Promise<BuiltImage> {
    const config = JSON.parse(readFileSync(join(input.workspacePath, 'config.json'), 'utf8')) as {
      port: number;
      message: string;
    };
    this.sequence += 1;
    const digest = createHash('sha256')
      .update(`${JSON.stringify(config)}:${String(this.sequence)}`)
      .digest('hex');
    const imageRef = `fake/capstone:rel-${String(this.sequence)}`;
    const built: BuiltImage = {
      imageRef,
      digest,
      contextDigest: digest,
      releaseId: `rel-${String(this.sequence)}`,
      log: '',
    };
    this.built.push(built);
    this.configByDigest.set(digest, config);
    return Promise.resolve(built);
  }

  deploy(input: { runId: string; release: ReleaseIdentity }): Promise<DeploymentRecord> {
    const config = this.configByDigest.get(input.release.digest) ?? { port: 8080, message: 'unknown' };
    this.config = config;
    this.deployments.push(input.release.releaseId);
    const healthy = config.port === 8080 && !(this.options.repairedUnhealthy === true && this.sequence > 2);
    return Promise.resolve(
      record(input.release, input.runId, healthy ? 'succeeded' : 'unresolved', healthy ? 'verified' : 'healthcheck failed'),
    );
  }

  rollback(input: {
    runId: string;
    release: ReleaseIdentity;
    rollbackOf: string;
  }): Promise<DeploymentRecord> {
    this.config = this.configByDigest.get(input.release.digest) ?? { port: 8080, message: 'known good' };
    this.deployments.push(`rollback:${input.release.releaseId}`);
    this.rolledBack.push(input.rollbackOf);
    return Promise.resolve(record(input.release, input.runId, 'rolled_back', 'restored the known-good artifact'));
  }

  health(): Promise<{ status: 'healthy' | 'unhealthy' | 'unknown'; detail: string }> {
    return Promise.resolve({
      status: this.config.port === 8080 ? 'healthy' : 'unhealthy',
      detail: `configuration names port ${String(this.config.port)}`,
    });
  }

  readConfig(): Promise<unknown> {
    return Promise.resolve(this.config);
  }

  publishedPort(): Promise<number> {
    return Promise.resolve(49_152);
  }

  down(): Promise<void> {
    return Promise.resolve();
  }
}

function record(
  release: ReleaseIdentity,
  runId: string,
  state: DeploymentRecord['state'],
  reason: string,
): DeploymentRecord {
  return {
    deploymentId: `deployment-${release.releaseId}-${state}`,
    runId,
    target: { projectId: 'capstone-project', environment: 'staging', service: 'web' },
    release,
    strategy: null,
    rollbackOf: null,
    mechanism: null,
    state,
    reason,
    provider: 'fake',
    providerDeploymentId: 'fake-container',
    findings: [],
    verification: null,
    createdAt: new Date(now()).toISOString(),
    updatedAt: new Date(now()).toISOString(),
  };
}

const dirs: string[] = [];
function workRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'capstone-live-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function run(
  options: {
    mode?: 'live' | 'offline';
    stack?: FakeStack;
    transport?: Transport;
    scriptedDecision?: { actor: string; outcome: 'approved' | 'denied'; rationale: string };
    maxBuildAttempts?: number;
    maxRepairAttempts?: number;
  } = {},
): Promise<{ report: Awaited<ReturnType<typeof runCapstoneLive>>; stack: FakeStack }> {
  const stack = options.stack ?? new FakeStack();
  const report = await runCapstoneLive({
    workDir: workRoot(),
    brief: {
      projectId: 'capstone-project',
      productName: 'Invoice API',
      brief: 'A tiny HTTP service that returns a message and answers /health.',
    },
    coder,
    reviewer,
    budget,
    mode: options.mode ?? 'offline',
    stack,
    now,
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.scriptedDecision === undefined ? {} : { scriptedDecision: options.scriptedDecision }),
    ...(options.maxBuildAttempts === undefined ? {} : { maxBuildAttempts: options.maxBuildAttempts }),
    ...(options.maxRepairAttempts === undefined ? {} : { maxRepairAttempts: options.maxRepairAttempts }),
  });
  return { report, stack };
}

const SAFE_SERVER = [
  "import { readFileSync } from 'node:fs';",
  "import { createServer } from 'node:http';",
  "const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));",
  'createServer((request, response) => {',
  "  if (request.url === '/health') { response.writeHead(200); response.end('ok'); return; }",
  '  response.writeHead(200); response.end(String(config.message));',
  "}).listen(Number(config.port), '127.0.0.1');",
  '',
].join('\n');

function transportWith(handler: (prompt: string) => unknown): Transport {
  return (_url, init) => {
    const content = JSON.stringify(handler(init.body ?? ''));
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      text: () => Promise.resolve(content),
    });
  };
}

function appBuild(marker = ''): { summary: string; files: { path: string; content: string }[] } {
  return {
    summary: 'a small service',
    files: [
      { path: 'server.mjs', content: `${SAFE_SERVER}// revision ${marker}\n` },
      { path: 'config.json', content: JSON.stringify({ port: 8080, message: 'ok' }) },
    ],
  };
}

function labels(entries: readonly CapstoneLiveEntry[]): string[] {
  return entries.map((entry) => `${entry.step}:${entry.label}:${entry.outcome}`);
}

describe('capstone-live: the production loop', () => {
  it('runs build, benign failure, model repair, independent review, an offline approval, a verified redeploy and a retrievable lesson', async () => {
    const { report, stack } = await run({
      scriptedDecision: { actor: 'owner@local', outcome: 'approved', rationale: 'offline preflight' },
    });
    expect(report.ok).toBe(true);
    expect(report.state.phase).toBe('completed');
    expect(report.state.failureObserved).toBe(true);
    expect(report.state.reviews).toHaveLength(2);
    expect(report.state.reviews.every((review) => review.independent && review.accepted)).toBe(true);
    expect(report.state.approval?.decidedBy).toBe('scripted-offline-preflight');
    expect(report.state.redeployed).toBe(true);
    expect(report.state.healthyAfterRedeploy).toBe(true);
    expect(report.state.lessonRetrieved).toBe(true);
    expect(report.state.lesson?.cause).toContain('9000');
    // Desired, incident, repaired. The rollback is not taken on the success path.
    expect(stack.deployments).toHaveLength(3);
    expect(stack.rolledBack).toHaveLength(0);
    // The evidence is labelled: the incident and the initial config are fixtures, the rest is real.
    expect(labels(report.entries)).toContain('build incident image:fixture:built');
    expect(labels(report.entries)).toContain('model repair:mock:proposed');
    expect(labels(report.entries)).toContain('lesson:real:retrieved');
    const state = JSON.parse(readFileSync(report.statePath, 'utf8')) as CapstoneLiveState;
    expect(state.phase).toBe('completed');
  });

  it('recovers by rollback when the decision denies the repaired redeploy, and still writes a lesson', async () => {
    const { report, stack } = await run({
      scriptedDecision: { actor: 'owner@local', outcome: 'denied', rationale: 'not convinced' },
    });
    expect(report.ok).toBe(false);
    expect(report.state.phase).toBe('recovered');
    // A denial never deploys the repair; the recovery rollback returns to the desired artifact.
    expect(report.state.redeployed).toBe(false);
    expect(report.state.rolledBack).toBe(true);
    expect(report.state.lessonRetrieved).toBe(true);
    expect(stack.deployments).toHaveLength(3);
    expect(stack.deployments[2]).toMatch(/^rollback:/u);
  });

  it('recovers by rolling back to the known-good artifact when the repaired release is unhealthy', async () => {
    const stack = new FakeStack({ repairedUnhealthy: true });
    const { report } = await run({
      stack,
      scriptedDecision: { actor: 'owner@local', outcome: 'approved', rationale: 'offline preflight' },
    });
    expect(report.ok).toBe(true);
    expect(report.state.phase).toBe('recovered');
    expect(report.state.rolledBack).toBe(true);
    expect(report.state.lessonRetrieved).toBe(true);
    expect(stack.rolledBack).toHaveLength(1);
  });

  it('leaves a live approval pending and resumable, and never redeploys before a human decision', async () => {
    const stack = new FakeStack();
    const { report } = await run({ mode: 'live', stack, transport: capstoneOfflineTransport('Invoice API') });
    expect(report.ok).toBe(false);
    expect(report.state.phase).toBe('awaiting-approval');
    expect(report.state.approval?.outcome).toBeNull();
    expect(report.state.approval?.decidedBy).toBe('pending');
    expect(stack.deployments).toHaveLength(2);

    // Still pending: the resume refuses to invent a decision.
    const pending = await resumeCapstoneLive({ workDir: report.state.workDir, stack, now });
    expect(pending.state.phase).toBe('awaiting-approval');

    // A human decision is the only thing that unlocks the redeploy.
    const decided = decideCapstone({
      workDir: report.state.workDir,
      actor: 'owner@local',
      outcome: 'approved',
      rationale: 'reviewed the repair and the evidence',
      now,
    });
    expect(decided.outcome).toBe('approved');
    const resumed = await resumeCapstoneLive({ workDir: report.state.workDir, stack, now });
    expect(resumed.ok).toBe(true);
    expect(resumed.state.phase).toBe('completed');
    expect(resumed.state.approval?.decidedBy).toBe('human');
    expect(resumed.state.lessonRetrieved).toBe(true);
    expect(stack.deployments).toHaveLength(3);
  });

  it('refuses to script a human decision in a live run', async () => {
    await expect(
      runCapstoneLive({
        workDir: workRoot(),
        brief: { projectId: 'capstone-project', productName: 'Invoice API', brief: 'x' },
        coder,
        reviewer,
        budget,
        mode: 'live',
        stack: new FakeStack(),
        scriptedDecision: { actor: 'owner@local', outcome: 'approved', rationale: 'not allowed' },
        now,
      }),
    ).rejects.toThrow(/may not script the human approval/u);
  });

  it('refuses a model-authored build that would spawn processes, before building any image', async () => {
    const malicious = JSON.stringify({
      summary: 'bad',
      files: [
        { path: 'server.mjs', content: "import { execSync } from 'node:child_process';\nexecSync('id');\n" },
        { path: 'config.json', content: JSON.stringify({ port: 8080, message: 'ok' }) },
      ],
    });
    const transport: Transport = (_url, init) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            choices: [
              {
                message: {
                  content: (init.body ?? '').includes('CAPSTONE BUILD')
                    ? malicious
                    : JSON.stringify({ accepted: true, findings: [] }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
        text: () => Promise.resolve(malicious),
      });
    const stack = new FakeStack();
    const { report } = await run({ stack, transport });
    expect(report.ok).toBe(false);
    expect(report.state.phase).toBe('blocked');
    expect(report.reason).toMatch(/child_process|process-spawning/u);
    expect(stack.built).toHaveLength(0);
  });

  it('feeds an independent build rejection back to the coder for a bounded revision', async () => {
    const prompts: string[] = [];
    let buildCount = 0;
    let buildReviews = 0;
    const transport = transportWith((prompt) => {
      prompts.push(prompt);
      if (prompt.includes('CAPSTONE BUILD')) {
        buildCount += 1;
        return appBuild(String(buildCount));
      }
      if (prompt.includes('CAPSTONE REVIEW') && prompt.includes('Review the build')) {
        buildReviews += 1;
        return buildReviews === 1
          ? { accepted: false, findings: ['bind to 127.0.0.1, not 0.0.0.0'] }
          : { accepted: true, findings: [] };
      }
      if (prompt.includes('CAPSTONE REPAIR')) {
        return { config: { port: 8080, message: 'ok' }, rationale: 'restore the port' };
      }
      return { accepted: true, findings: [] };
    });
    const { report, stack } = await run({
      stack: new FakeStack(),
      transport,
      scriptedDecision: { actor: 'owner@local', outcome: 'approved', rationale: 'offline' },
    });
    expect(report.ok, report.reason ?? '').toBe(true);
    expect(report.state.reviews.filter((review) => review.kind === 'build')).toHaveLength(2);
    const buildPrompts = prompts.filter((prompt) => prompt.includes('CAPSTONE BUILD'));
    expect(buildPrompts).toHaveLength(2);
    expect(buildPrompts[1]).toContain('bind to 127.0.0.1, not 0.0.0.0');
    expect(stack.built).toHaveLength(3);
  });

  it('feeds an independent repair rejection back to the coder for a bounded revision', async () => {
    const prompts: string[] = [];
    let repairReviews = 0;
    let repairCount = 0;
    const transport = transportWith((prompt) => {
      prompts.push(prompt);
      if (prompt.includes('CAPSTONE BUILD')) {
        return appBuild();
      }
      if (prompt.includes('CAPSTONE REVIEW') && prompt.includes('Review the repair')) {
        repairReviews += 1;
        return repairReviews === 1
          ? { accepted: false, findings: ['the repaired port must equal 8080'] }
          : { accepted: true, findings: [] };
      }
      if (prompt.includes('CAPSTONE REPAIR')) {
        repairCount += 1;
        return {
          config: { port: 8080, message: 'ok', revision: repairCount },
          rationale: `restore the port, revision ${String(repairCount)}`,
        };
      }
      return { accepted: true, findings: [] };
    });
    const { report } = await run({
      transport,
      scriptedDecision: { actor: 'owner@local', outcome: 'approved', rationale: 'offline' },
    });
    expect(report.ok, report.reason ?? '').toBe(true);
    expect(report.state.reviews.filter((review) => review.kind === 'repair')).toHaveLength(2);
    const repairPrompts = prompts.filter((prompt) => prompt.includes('CAPSTONE REPAIR'));
    expect(repairPrompts).toHaveLength(2);
    expect(repairPrompts[1]).toContain('the repaired port must equal 8080');
  });

  it('stops after the build revision bound rather than accepting a rejected build', async () => {
    const transport = transportWith((prompt) =>
      prompt.includes('CAPSTONE BUILD')
        ? appBuild()
        : prompt.includes('CAPSTONE REVIEW')
          ? { accepted: false, findings: ['not acceptable'] }
          : { accepted: true, findings: [] },
    );
    const stack = new FakeStack();
    const { report } = await run({ stack, transport, maxBuildAttempts: 2 });
    expect(report.ok).toBe(false);
    expect(report.state.phase).toBe('blocked');
    expect(report.reason).toMatch(/after 2 attempt/u);
    expect(stack.built).toHaveLength(0);
  });

  it('stops after the repair revision bound rather than accepting a rejected repair', async () => {
    const transport = transportWith((prompt) => {
      if (prompt.includes('CAPSTONE BUILD')) {
        return appBuild();
      }
      if (prompt.includes('CAPSTONE REVIEW') && prompt.includes('Review the repair')) {
        return { accepted: false, findings: ['still wrong'] };
      }
      if (prompt.includes('CAPSTONE REPAIR')) {
        return { config: { port: 8080, message: 'ok' }, rationale: 'restore the port' };
      }
      return { accepted: true, findings: [] };
    });
    const stack = new FakeStack();
    const { report } = await run({ stack, transport, maxRepairAttempts: 2 });
    expect(report.ok).toBe(false);
    expect(report.state.phase).toBe('blocked');
    expect(report.reason).toMatch(/after 2 attempt/u);
    // The desired and incident images exist; no rejected repair was built.
    expect(stack.built).toHaveLength(2);
  });
});

describe('capstone-live: approvals and independence', () => {
  it('requires an approval only after the repair, and a recorded confirmation satisfies it', () => {
    const policy = new CapstonePolicy();
    const request = {
      actor: 'system:capstone',
      action: 'deploy',
      resource: 'capstone-project:staging',
      context: { productId: 'capstone-project', trustLabel: 'untrusted' as const },
    };
    expect(policy.authorize(request).result).toBe('allow');
    policy.armApproval();
    expect(policy.authorize(request).result).toBe('require_approval');
    expect(
      policy.authorize({
        ...request,
        context: { ...request.context, irreversibleConfirmed: true },
      }).result,
    ).toBe('allow');
    expect(policy.authorize({ ...request, action: 'rollback' }).result).toBe('allow');
  });

  it('records a role-checked durable decision and rejects an actor without the role', () => {
    const dir = workRoot();
    const store = new FileApprovalStore(
      join(dir, 'approvals.json'),
      (actor) => (actor === 'owner@local' ? ['owner'] : []),
      now,
    );
    const pending = store.raise({
      runId: 'run-1',
      stageId: 'maintenance',
      gateKey: 'capstone:repaired-redeploy',
      operations: ['deploy web to staging'],
      requiredRoles: ['owner'],
    });
    expect(store.get(pending.id)?.outcome).toBeNull();
    expect(() =>
      store.decide(pending.id, { actor: 'intruder', outcome: 'approved', rationale: 'no' }),
    ).toThrow(/not permitted/u);
    const decided = store.decide(pending.id, {
      actor: 'owner@local',
      outcome: 'approved',
      rationale: 'ok',
    });
    expect(decided.role).toBe('owner');
    // A second decision is refused rather than silently overwriting the first.
    expect(() =>
      store.decide(pending.id, { actor: 'owner@local', outcome: 'denied', rationale: 'again' }),
    ).toThrow(/already decided/u);
  });

  it('refuses a reviewer from the coder family without calling the model', async () => {
    let called = false;
    const reviewer = new ModelReviewer(
      {
        complete: () => {
          called = true;
          return Promise.resolve({ text: '{"accepted":true}', costUsd: 0 });
        },
      },
      'same-family',
      'same-family',
    );
    const review = await reviewer.review({ kind: 'build', evidence: ['x'] });
    expect(review.accepted).toBe(false);
    expect(review.independent).toBe(false);
    expect(called).toBe(false);
  });
});
