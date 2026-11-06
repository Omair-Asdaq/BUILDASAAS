import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { createPool } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { Tracer } from '@buildasaas/observability';
import type { Span } from '@buildasaas/observability';
import { DefaultModelGateway, OpenAiAdapter, routeKey } from '@buildasaas/model-gateway';
import { AGENT_PATH_INTERNAL_ACTIONS, InMemoryEffectLedger, InMemoryEventSink, InMemoryRunStore, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { ProviderCostBudget, Transport } from '@buildasaas/model-gateway';
import type {
  AcceptancePort,
  CheckResult,
  PathCompletion,
  PathCompletionRequest,
  PathModel,
} from '@buildasaas/runtime';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, describe, expect, it } from 'vitest';

import {
  AGENT_PATH_STAGES,
  DEFAULT_AGENT_PATH_MAX_TOKENS,
  GOVERNANCE_DECLINED_EVENT,
  MAX_TRACKED_AGENT_PATH_RUNS,
  SandboxAcceptance,
  createAgentPathHandlers,
  createPathGateways,
  defaultAgentPathPorts,
  createWorkerModelGateways,
  egressRunnerConfig,
  loadAgentPathWorkerConfig,
  loadReviewModelConfig,
  MODEL_USAGE_EVENT,
  runWorkspaceSegment,
  specialistOf,
  usageRecordingModel,
} from './agent-path.js';
import type {
  AgentPathPorts,
  AgentPathWorkerConfig,
  ModelEnv,
  ModelUsagePayload,
} from './agent-path.js';

const dirs: string[] = [];

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-agent-path-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A deterministic model: the reply is a pure function of the prompt. */
class FakeModel implements PathModel {
  readonly prompts: string[] = [];
  readonly requests: PathCompletionRequest[] = [];
  constructor(private readonly reply: (prompt: string) => string) {}

  complete(request: PathCompletionRequest): Promise<PathCompletion> {
    this.prompts.push(request.prompt);
    this.requests.push(request);
    return Promise.resolve({
      text: this.reply(request.prompt),
      provider: 'fake',
      model: 'fake-1',
      cached: false,
      finishReason: null,
    });
  }
}

class FakeRunner implements SandboxRunner {
  readonly commands: string[][] = [];
  /** Every request's mount, so a case that scored no workspace can be named rather than assumed. */
  readonly runs: { command: string[]; workspace: string | undefined }[] = [];
  constructor(private readonly exit: () => number = () => 0) {}

  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.commands.push([...request.command]);
    this.runs.push({ command: [...request.command], workspace: request.workspace });
    const exitCode = this.exit();
    return Promise.resolve({
      exitCode,
      stdout: exitCode === 0 ? 'ok' : '',
      stderr: exitCode === 0 ? '' : 'failed',
      timedOut: false,
      durationMs: 1,
    });
  }
}

class FakeAcceptance implements AcceptancePort {
  constructor(private readonly checks: readonly CheckResult[]) {}
  results(): Promise<readonly CheckResult[]> {
    return Promise.resolve(this.checks);
  }
}

const PASSED: CheckResult = { name: 'acceptance:export', status: 'passed', detail: 'ok' };

const patch = (label: string): string =>
  JSON.stringify({ summary: label, files: [{ path: 'src/a.ts', content: label }] });

function config(overrides: Partial<AgentPathWorkerConfig> = {}): AgentPathWorkerConfig {
  return {
    root: root(),
    image: 'node:20',
    checks: [{ name: 'build', command: ['pnpm', 'build'] }],
    acceptance: [],
    egressAllowlist: [],
    maxRevisions: 2,
    coderFamily: 'family-a',
    reviewerFamily: 'family-b',
    ...overrides,
  };
}

function ports(overrides: Partial<AgentPathPorts> = {}): AgentPathPorts {
  return {
    coder: {
      family: 'family-a',
      tier: 'L',
      model: new FakeModel((prompt) =>
        prompt.includes('Decompose') ? '1. do the thing' : patch('first'),
      ),
    },
    reviewer: {
      family: 'family-b',
      tier: 'L',
      model: new FakeModel(() => JSON.stringify({ accepted: true, findings: [] })),
    },
    policy: new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec', 'model_call'] }),
    runner: new FakeRunner(),
    acceptance: () => new FakeAcceptance([PASSED]),
    ...overrides,
  };
}

function span(): Span {
  return new Tracer().startTrace('run-path').root('stage');
}

const context = (runId: string, spec = 'the export must return a PDF') => ({
  runId,
  stageKey: 'stage',
  params: { spec },
  span: span(),
});

describe('agent-path worker configuration', () => {
  it('is inert until AGENT_PATH_ROOT is set: an unconfigured worker registers nothing', () => {
    expect(loadAgentPathWorkerConfig({})).toBeUndefined();
    expect(loadAgentPathWorkerConfig({ AGENT_PATH_IMAGE: 'node:20' })).toBeUndefined();
  });

  it('refuses a configuration that names no check, because a path with no checks cannot pass', () => {
    expect(() =>
      loadAgentPathWorkerConfig({ AGENT_PATH_ROOT: '.', AGENT_PATH_IMAGE: 'node:20' }),
    ).toThrow(/AGENT_PATH_CHECKS must name at least one check/);
  });

  it('refuses a check list that is not JSON, and a check without a command', () => {
    const base = { AGENT_PATH_ROOT: '.', AGENT_PATH_IMAGE: 'node:20' };
    expect(() => loadAgentPathWorkerConfig({ ...base, AGENT_PATH_CHECKS: 'pnpm build' })).toThrow(
      /AGENT_PATH_CHECKS must be a JSON array/,
    );
    expect(() =>
      loadAgentPathWorkerConfig({ ...base, AGENT_PATH_CHECKS: '[{"name":"build","command":[]}]' }),
    ).toThrow(/needs a non-empty command array/);
  });

  it('refuses a null check entry instead of dereferencing it', () => {
    const base = { AGENT_PATH_ROOT: '.', AGENT_PATH_IMAGE: 'node:20' };
    expect(() => loadAgentPathWorkerConfig({ ...base, AGENT_PATH_CHECKS: '[null]' })).toThrow(
      /every check must be an object/,
    );
  });

  it('requires a declared coder and reviewer family — neither is inferred', () => {
    const base = {
      AGENT_PATH_ROOT: '.',
      AGENT_PATH_IMAGE: 'node:20',
      AGENT_PATH_CHECKS: '[{"name":"build","command":["pnpm","build"]}]',
    };
    expect(() => loadAgentPathWorkerConfig(base)).toThrow(/AGENT_PATH_CODER_FAMILY is required/);
    expect(() => loadAgentPathWorkerConfig({ ...base, AGENT_PATH_CODER_FAMILY: 'a' })).toThrow(
      /AGENT_PATH_REVIEWER_FAMILY is required/,
    );
  });

  it('parses a complete configuration, defaulting the revision bound', () => {
    const parsed = loadAgentPathWorkerConfig({
      AGENT_PATH_ROOT: '.',
      AGENT_PATH_IMAGE: 'node:20',
      AGENT_PATH_CHECKS: '[{"name":"build","command":["pnpm","build"]}]',
      AGENT_PATH_CODER_FAMILY: 'family-a',
      AGENT_PATH_REVIEWER_FAMILY: 'family-b',
    });
    expect(parsed?.maxRevisions).toBe(3);
    expect(parsed?.checks).toEqual([{ name: 'build', command: ['pnpm', 'build'] }]);
  });

  describe("C's stages", () => {
    const minimal = {
      AGENT_PATH_ROOT: '.',
      AGENT_PATH_IMAGE: 'node:22',
      AGENT_PATH_CHECKS: '[{"name":"build","command":["node","--test"]}]',
      AGENT_PATH_CODER_FAMILY: 'a',
      AGENT_PATH_REVIEWER_FAMILY: 'b',
    };

    it("defaults each to C's: edits, a decomposed change, medium effort, the fixed view, no QA without a command", () => {
      expect(loadAgentPathWorkerConfig(minimal)).toMatchObject({
        editFormat: 'search-replace',
        maxSteps: 6,
        reasoningEffort: 'medium',
        contextMode: 'fixed',
      });
      expect(loadAgentPathWorkerConfig(minimal)?.qa).toBeUndefined();
    });

    it('reads each from the environment, and refuses what it does not know', () => {
      const parsed = loadAgentPathWorkerConfig({
        ...minimal,
        AGENT_PATH_QA_COMMAND: '["node","--test","qa/spec.test.mjs"]',
        AGENT_PATH_QA_PATH: 'qa/spec.test.mjs',
        AGENT_PATH_EDIT_FORMAT: 'whole',
        AGENT_PATH_MAX_STEPS: '0',
        AGENT_PATH_REASONING_EFFORT: 'provider',
        AGENT_PATH_CONTEXT: 'selected',
      });
      expect(parsed).toMatchObject({ editFormat: 'whole', maxSteps: 0, contextMode: 'selected' });
      expect(parsed?.reasoningEffort).toBeUndefined();
      expect(parsed?.qa).toMatchObject({
        path: 'qa/spec.test.mjs',
        command: ['node', '--test', 'qa/spec.test.mjs'],
        reasoningEffort: 'low',
      });
      expect(() => loadAgentPathWorkerConfig({ ...minimal, AGENT_PATH_EDIT_FORMAT: 'diff' })).toThrow(
        /AGENT_PATH_EDIT_FORMAT must be one of search-replace, whole/,
      );
      expect(() => loadAgentPathWorkerConfig({ ...minimal, AGENT_PATH_MAX_STEPS: '-1' })).toThrow(
        /AGENT_PATH_MAX_STEPS must be an integer >= 0/,
      );
      expect(() => loadAgentPathWorkerConfig({ ...minimal, AGENT_PATH_QA_PATH: 'qa/x.test.mjs' })).toThrow(
        /set together or not at all/,
      );
      expect(() =>
        loadAgentPathWorkerConfig({ ...minimal, AGENT_PATH_QA_COMMAND: '["node","--test"]' }),
      ).toThrow(/set together or not at all/);
    });

    it("runs the path with them: a breakdown from the planner, at the configured effort", async () => {
      const coder = new FakeModel((prompt) =>
        prompt.includes('implementation steps, for a coder')
          ? JSON.stringify({ steps: [{ title: 'all of it', changes: ['src/a.ts'] }] })
          : patch('first'),
      );
      const handlers = createAgentPathHandlers(
        config({ editFormat: 'whole', maxSteps: 6, reasoningEffort: 'medium', contextMode: 'fixed' }),
        ports({ coder: { family: 'family-a', tier: 'L', model: coder } }),
      );
      await handlers.plan.run({ ...context('run-c'), stageKey: 'plan' });
      await handlers.code.run({ ...context('run-c'), stageKey: 'code' });
      expect(coder.requests[0]).toMatchObject({ promptVersion: 'agent-path/breakdown@1', reasoningEffort: 'medium' });
      expect(coder.requests[1]?.reasoningEffort).toBe('medium');
    });
  });

  describe('installs and the egress proxy', () => {
    const minimal = {
      AGENT_PATH_ROOT: '.',
      AGENT_PATH_IMAGE: 'node:22',
      AGENT_PATH_CHECKS: '[{"name":"build","command":["node","--test"]}]',
      AGENT_PATH_CODER_FAMILY: 'a',
      AGENT_PATH_REVIEWER_FAMILY: 'b',
    };
    const proxy = {
      SANDBOX_EGRESS_NETWORK: 'buildasaas-egress',
      SANDBOX_EGRESS_PROXY: 'http://egress-proxy:3128',
      SANDBOX_EGRESS_HOSTS: 'registry.npmjs.org',
    };

    it('installs nothing and needs no proxy when no install is configured', () => {
      const parsed = loadAgentPathWorkerConfig(minimal);
      expect(parsed?.install).toBeUndefined();
      expect(parsed?.egress).toBeUndefined();
      expect(egressRunnerConfig(parsed?.egress)).toEqual({});
    });

    it('parses an install that reaches only what the proxy grants', () => {
      const parsed = loadAgentPathWorkerConfig({
        ...minimal,
        ...proxy,
        AGENT_PATH_INSTALL: '["npm","install","--ignore-scripts"]',
        AGENT_PATH_INSTALL_EGRESS: 'registry.npmjs.org',
      });
      expect(parsed?.install).toMatchObject({
        command: ['npm', 'install', '--ignore-scripts'],
        egressAllowlist: ['registry.npmjs.org'],
        env: { npm_config_cache: '/tmp/.npm' },
      });
      expect(egressRunnerConfig(parsed?.egress)).toEqual({
        egressNetwork: 'buildasaas-egress',
        egressProxyUrl: 'http://egress-proxy:3128',
        egressHosts: ['registry.npmjs.org'],
      });
    });

    it('refuses at boot an install that needs a network nobody configured, or more than it grants', () => {
      const install = {
        AGENT_PATH_INSTALL: '["npm","install"]',
        AGENT_PATH_INSTALL_EGRESS: 'registry.npmjs.org',
      };
      expect(() => loadAgentPathWorkerConfig({ ...minimal, ...install })).toThrow(
        /SANDBOX_EGRESS_NETWORK/,
      );
      expect(() =>
        loadAgentPathWorkerConfig({
          ...minimal,
          ...proxy,
          ...install,
          AGENT_PATH_INSTALL_EGRESS: 'evil.example',
        }),
      ).toThrow(/does not grant: evil\.example/);
      expect(() =>
        loadAgentPathWorkerConfig({ ...minimal, ...proxy, SANDBOX_EGRESS_HOSTS: '' }),
      ).toThrow(/must be configured together/);
      expect(() =>
        loadAgentPathWorkerConfig({ ...minimal, AGENT_PATH_INSTALL: 'npm install' }),
      ).toThrow(/AGENT_PATH_INSTALL must be a JSON array/);
      expect(() =>
        loadAgentPathWorkerConfig({
          ...minimal,
          ...proxy,
          AGENT_PATH_INSTALL_EGRESS: 'registry.npmjs.org',
        }),
      ).toThrow(/AGENT_PATH_INSTALL \(the command\) is not/);
    });

    it('carries a package allowlist into the install, and refuses one that names no package', () => {
      const install = {
        ...minimal,
        ...proxy,
        AGENT_PATH_INSTALL: '["npm","install","--ignore-scripts"]',
        AGENT_PATH_INSTALL_EGRESS: 'registry.npmjs.org',
      };
      expect(loadAgentPathWorkerConfig(install)?.install?.allowedPackages).toBeUndefined();
      expect(
        loadAgentPathWorkerConfig({ ...install, AGENT_PATH_INSTALL_ALLOWLIST: 'zod, @types/node' })
          ?.install?.allowedPackages,
      ).toEqual(['zod', '@types/node']);
      expect(() =>
        loadAgentPathWorkerConfig({ ...install, AGENT_PATH_INSTALL_ALLOWLIST: 'zod,Left Pad' }),
      ).toThrow(/names what is not a package: Left Pad/);
      expect(() =>
        loadAgentPathWorkerConfig({ ...minimal, AGENT_PATH_INSTALL_ALLOWLIST: 'zod' }),
      ).toThrow(/AGENT_PATH_INSTALL_ALLOWLIST is set but AGENT_PATH_INSTALL/);
    });
  });

  it('gives a model request the configured timeout, refusing a nonsense one', () => {
    const modelEnv = {
      MODEL_API_KEY: 'k',
      MODEL_BASE_URL: 'https://api.commandcode.ai',
      MODEL_NAME: 'm',
    };
    expect(createWorkerModelGateways(modelEnv).tier).toBe('L');
    expect(() => createWorkerModelGateways({ ...modelEnv, MODEL_REQUEST_TIMEOUT_MS: '0' })).toThrow(
      /MODEL_REQUEST_TIMEOUT_MS must be an integer >= 1/,
    );
  });

  it('refuses a revision bound below 1', () => {
    expect(() =>
      loadAgentPathWorkerConfig({
        AGENT_PATH_ROOT: '.',
        AGENT_PATH_IMAGE: 'node:20',
        AGENT_PATH_CHECKS: '[{"name":"build","command":["pnpm","build"]}]',
        AGENT_PATH_CODER_FAMILY: 'a',
        AGENT_PATH_REVIEWER_FAMILY: 'b',
        AGENT_PATH_MAX_REVISIONS: '0',
      }),
    ).toThrow(/AGENT_PATH_MAX_REVISIONS must be an integer >= 1/);
  });
});

describe('the four stages are registered in the worker registry', () => {
  /**
   * Every action the four stages declare. The boundary asks about them, so a fixture that leaves one out
   * would deny the stage before its body and test something other than what it says it tests.
   */
  const everyDeclaredAction = ['read', 'write', 'sandbox_exec', 'model_call', 'egress'];

  it('refuses concurrent stages for the same run without replacing its cancellation signal', async () => {
    let finish!: (value: PathCompletion) => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const response = new Promise<PathCompletion>((resolve) => { finish = resolve; });
    let calls = 0;
    const model: PathModel = { complete: () => { calls += 1; started(); return response; } };
    const handlers = createAgentPathHandlers(config(), ports({ coder: { family: 'family-a', tier: 'L', model } }));
    const abort = new AbortController();
    const first = handlers.plan.run({ ...context('concurrent-session', 'fixture'), stageKey: 'plan', signal: abort.signal });
    await entered;
    await expect(handlers.plan.run({ ...context('concurrent-session', 'fixture'), stageKey: 'plan' }))
      .rejects.toMatchObject({ outcome: 'unresolved' });
    abort.abort();
    finish({ text: 'late plan', provider: 'fake', model: 'fake-1', cached: false, finishReason: null });
    await expect(first).rejects.toMatchObject({ outcome: 'unresolved' });
    expect(calls).toBe(1);
  });

  it('refuses a late-completing plan whose session was evicted while it ran', async () => {
    let finishSlow!: (value: PathCompletion) => void;
    let announceSlow!: () => void;
    const slowStarted = new Promise<void>((resolve) => { announceSlow = resolve; });
    const slow = new Promise<PathCompletion>((resolve) => { finishSlow = resolve; });
    let calls = 0;
    const model: PathModel = { complete: () => {
      calls += 1;
      if (calls === 1) { announceSlow(); return slow; }
      return Promise.resolve({ text: 'fixture plan', provider: 'fake', model: 'fake-1', cached: false, finishReason: null });
    } };
    const handlers = createAgentPathHandlers(config(), ports({ coder: { family: 'family-a', tier: 'L', model } }));
    const first = handlers.plan.run({ ...context('slow-evicted', 'fixture'), stageKey: 'plan' });
    await slowStarted;
    for (let i = 0; i < MAX_TRACKED_AGENT_PATH_RUNS; i += 1) {
      await handlers.plan.run({ ...context(`evict-${i}`, 'fixture'), stageKey: 'plan' });
    }
    finishSlow({ text: 'late plan', provider: 'fake', model: 'fake-1', cached: false, finishReason: null });
    await first;
    const before = calls;
    await expect(handlers.code.run({ ...context('slow-evicted', 'fixture'), stageKey: 'code', completedStageKeys: ['plan'] }))
      .rejects.toMatchObject({ outcome: 'unresolved' });
    expect(calls).toBe(before);
  });

  it('refuses a later stage when the earlier in-memory session is unavailable', async () => {
    const coder = new FakeModel(() => patch('fixture'));
    const handlers = createAgentPathHandlers(config(), ports({
      coder: { family: 'family-a', tier: 'L', model: coder },
    }));
    await expect(handlers.code.run({ ...context('lost-live-session', 'fixture'),
      stageKey: 'code', completedStageKeys: ['plan'] }))
      .rejects.toMatchObject({ outcome: 'unresolved' });
    expect(coder.requests).toHaveLength(0);
  });

  it('refuses a later stage whose specification differs from the established run', async () => {
    const coder = new FakeModel(() => patch('fixture'));
    const handlers = createAgentPathHandlers(config(), ports({
      coder: { family: 'family-a', tier: 'L', model: coder },
    }));
    await handlers.plan.run(context('spec-mismatch', 'original task'));
    const calls = coder.requests.length;
    await expect(handlers.code.run(context('spec-mismatch', 'different task')))
      .rejects.toMatchObject({ outcome: 'failed' });
    expect(coder.requests).toHaveLength(calls);
  });

  it('refuses a later stage with a missing specification', async () => {
    const handlers = createAgentPathHandlers(config(), ports());
    await handlers.plan.run(context('spec-missing', 'original task'));
    await expect(handlers.code.run({ ...context('spec-missing'), params: {} }))
      .rejects.toMatchObject({ outcome: 'failed' });
  });

  it('does not start code after a replayed plan if the in-memory plan was lost', async () => {
    const policy = new PolicyEngine({ allowedActions: everyDeclaredAction });
    const coder = new FakeModel(() => patch('fixture'));
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: coder } }));
    const effects = new InMemoryEffectLedger();
    const key = { runId: 'lost-plan-session', stageKey: 'plan', effectKey: 'plan' };
    await effects.claim(key, 'read', 'fixture-owner');
    await effects.complete(key, 'a previous plan', 'fixture-owner');
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(), effects,
      runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'lost-plan-session', actor: 'operator', kind: 'build', stages: [
      { key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture' } },
      { key: 'code', action: 'write', resource: 'workspace', params: { spec: 'fixture' } },
    ] });
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'unresolved']);
    expect(result.stages[1]?.detail).toMatch(/replay.*session/i);
    expect(coder.requests).toHaveLength(0);
  });

  it('continues after a replayed plan when the same worker still has its session', async () => {
    const policy = new PolicyEngine({ allowedActions: everyDeclaredAction });
    let calls = 0;
    const coder = new FakeModel(() => calls++ === 0 ? 'fixture retained plan' : patch('fixture'));
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: coder } }));
    await handlers.plan.run({ ...context('retained-plan-session', 'fixture'), stageKey: 'plan' });
    const effects = new InMemoryEffectLedger();
    const key = { runId: 'retained-plan-session', stageKey: 'plan', effectKey: 'plan' };
    await effects.claim(key, 'read', 'fixture-owner');
    await effects.complete(key, 'fixture retained plan', 'fixture-owner');
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(), effects,
      runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'retained-plan-session', actor: 'operator', kind: 'build', stages: [
      { key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture' } },
      { key: 'code', action: 'write', resource: 'workspace', params: { spec: 'fixture' } },
    ] });
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'succeeded']);
    expect(coder.prompts[1]).toContain('fixture retained plan');
  });

  it('does not run tests after replayed code if the in-memory session was lost', async () => {
    const policy = new PolicyEngine({ allowedActions: everyDeclaredAction });
    const runner = new FakeRunner();
    const handlers = createAgentPathHandlers(config(), ports({ policy, runner }));
    const effects = new InMemoryEffectLedger();
    const key = { runId: 'lost-code-session', stageKey: 'code', effectKey: 'code' };
    await effects.claim(key, 'write', 'fixture-owner');
    await effects.complete(key, 'a previous candidate', 'fixture-owner');
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(), effects,
      runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'lost-code-session', actor: 'operator', kind: 'build', stages: [
      { key: 'code', action: 'write', resource: 'workspace', params: { spec: 'fixture' } },
      { key: 'test', action: 'sandbox_exec', resource: 'sandbox:tests', params: { spec: 'fixture' } },
    ] });
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'unresolved']);
    expect(runner.commands).toHaveLength(0);
  });

  it('rejects a stage project that differs from its run product before calling the model', async () => {
    const policy = new PolicyEngine({ allowedActions: ['read', 'model_call'] });
    const coder = new FakeModel(() => 'fixture plan');
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: coder } }));
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'mismatch-agent-project', actor: 'operator', kind: 'build',
      productId: 'product-a', stages: [{ key: 'plan', action: 'read', resource: 'model:planner',
        params: { spec: 'make a change', projectId: 'product-b' } }] });
    // The executor's project check refuses the stage before the handler: `denied`, with no model call.
    expect({ calls: coder.requests.length, status: result.stages[0]?.status }).toEqual({ calls: 0, status: 'denied' });
    expect(result.stages[0]?.detail).toMatch(/project.*product/i);
  });

  it('uses the run product for model policy when a stage omits its project', async () => {
    const allow = new PolicyEngine({ allowedActions: ['read', 'model_call'] });
    const policy = { authorize: (request: Parameters<PolicyEngine['authorize']>[0]) =>
      request.action === 'model_call' && request.context?.productId === 'product-a'
        ? { result: 'deny' as const, reason: 'fixture product denied', at: new Date().toISOString() }
        : allow.authorize(request) };
    const coder = new FakeModel(() => 'fixture plan');
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: coder } }));
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'run-scope-agent-model', actor: 'operator', kind: 'build',
      productId: 'product-a', stages: [{ key: 'plan', action: 'read', resource: 'model:planner',
        params: { spec: 'make a change' } }] });
    // The stage omits the project, so the only source of one is the run — and the boundary's probe of the
    // declared `model_call` carries it, which is why the fixture's product rule refuses the stage before
    // the handler. `denied`, not `failed`: the refusal happens at the boundary, naming the action.
    expect({ calls: coder.requests.length, status: result.stages[0]?.status }).toEqual({ calls: 0, status: 'denied' });
    expect(result.stages[0]?.detail).toMatch(/internal action it declared, 'model_call', is denied.*fixture product denied/);
  });

  it('rejects a project change between stages of the same unscoped run', async () => {
    const policy = new PolicyEngine({ allowedActions: everyDeclaredAction });
    let calls = 0;
    const coder = new FakeModel(() => calls++ === 0 ? 'fixture plan' : patch('fixture'));
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: coder } }));
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'changing-agent-project', actor: 'operator', kind: 'build',
      stages: [
        { key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture', projectId: 'project-a' } },
        { key: 'code', action: 'write', resource: 'workspace', params: { spec: 'fixture', projectId: 'project-b' } },
      ] });
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'failed']);
    expect(coder.requests).toHaveLength(1);
    expect(result.stages[1]?.detail).toMatch(/project.*scope/i);
  });

  it('retains the established agent project when a later stage omits it', async () => {
    const seen: (string | undefined)[] = [];
    const allow = new PolicyEngine({ allowedActions: everyDeclaredAction });
    const policy = { authorize: (request: Parameters<PolicyEngine['authorize']>[0]) => {
      // The path's own model check asks on the model resource; the executor's boundary probe of the
      // declared action asks on the stage's (`model:planner`, `workspace`), so it is not one of these.
      if (request.action === 'model_call' && request.resource === 'model:coder') {
        seen.push(request.context?.productId);
      }
      return allow.authorize(request);
    } };
    let calls = 0;
    const coder = new FakeModel(() => calls++ === 0 ? 'fixture plan' : patch('fixture'));
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: coder } }));
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'inherited-agent-project', actor: 'operator', kind: 'build',
      stages: [
        { key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture', projectId: 'project-a' } },
        { key: 'code', action: 'write', resource: 'workspace', params: { spec: 'fixture' } },
      ] });
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'succeeded']);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((project) => project === 'project-a')).toBe(true);
  });

  it('does not retry a provider after a model kill switch becomes active', async () => {
    let calls = 0;
    const policy = new PolicyEngine({ allowedActions: ['read', 'model_call'], liveKillSwitches: () => calls > 0
      ? [{ enabled: true, scope: 'global', scopeRef: null, reason: 'fixture switch' }] : [] });
    const transport: Transport = () => {
      calls++;
      const first = calls === 1;
      const body = first ? { error: { message: 'temporary fixture error' } }
        : { choices: [{ message: { content: 'plan' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
      return Promise.resolve({ ok: !first, status: first ? 500 : 200,
        json: () => Promise.resolve(body), text: () => Promise.resolve('fixture') });
    };
    const gateway = new DefaultModelGateway({ providers: { openai: new OpenAiAdapter({ apiKey: 'fixture', transport }) },
      routes: { L: [{ provider: 'openai', model: 'fixture' }] }, retry: { maxAttempts: 2, baseDelayMs: 0 } });
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: gateway } }));
    await expect(handlers.plan.run(context('retry-policy'))).rejects.toThrow(/policy deny.*fixture switch/);
    expect(calls).toBe(1);
  });

  it('denies a forged read action before the code handler calls the model', async () => {
    const policy = new PolicyEngine({ allowedActions: ['read'] });
    const coder = new FakeModel(() => patch('unauthorized'));
    const handlers = createAgentPathHandlers(config(), ports({
      policy, coder: { family: 'family-a', tier: 'L', model: coder },
    }));
    const events = new InMemoryEventSink();
    const executor = new RunExecutor({
      tracer: new Tracer(), policy, eventLog: events, effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE,
    });
    const result = await executor.execute({
      runId: 'forged-agent-code', actor: 'operator', kind: 'build',
      stages: [{ key: 'code', action: 'read', resource: 'workspace', params: { spec: 'make a change' } }],
    });
    expect({ status: result.stages[0]?.status, modelCalls: coder.requests.length })
      .toEqual({ status: 'denied', modelCalls: 0 });
    expect(events.types()).toContain('stage.denied');
  });

  it.each([
    { key: 'plan', action: 'read', resource: 'other' },
    { key: 'test', action: 'read', resource: 'sandbox:tests' },
    { key: 'review', action: 'read', resource: 'other' },
  ])('denies altered authority for $key before invoking its handler', async (stage) => {
    const policy = new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec'] });
    const coder = new FakeModel(() => 'plan');
    const reviewer = new FakeModel(() => '{"accepted":true,"findings":[]}');
    const runner = new FakeRunner();
    const handlers = createAgentPathHandlers(config(), ports({ policy, runner,
      coder: { family: 'family-a', tier: 'L', model: coder },
      reviewer: { family: 'family-b', tier: 'L', model: reviewer } }));
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: `forged-${stage.key}`, actor: 'operator', kind: 'build',
      stages: [{ ...stage, params: { spec: 'fixture' } }] });
    expect(result.stages[0]?.status).toBe('denied');
    expect(coder.requests).toHaveLength(0);
    expect(reviewer.requests).toHaveLength(0);
    expect(runner.commands).toHaveLength(0);
  });

  it('lets a correctly described and authorized plan reach the model', async () => {
    // Everything the `plan` stage declares is allowed, which is what "correctly authorized" now means:
    // the boundary probes the declaration, and a policy that allows the stage but not the model call it
    // declares would deny it.
    const policy = new PolicyEngine({ allowedActions: everyDeclaredAction });
    const coder = new FakeModel(() => 'make a plan');
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: coder } }));
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'authorized-plan', actor: 'operator', kind: 'build',
      stages: [{ key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture' } }] });
    expect(result.stages[0]?.status).toBe('succeeded');
    expect(coder.requests).toHaveLength(1);
  });

  it('holds the correctly described code stage when its approval is missing', async () => {
    const policy = { authorize: () => ({ result: 'require_approval' as const, reason: 'fixture hold', at: new Date().toISOString() }) };
    const coder = new FakeModel(() => patch('unauthorized'));
    const handlers = createAgentPathHandlers(config(), ports({ policy,
      coder: { family: 'family-a', tier: 'L', model: coder } }));
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'held-code', actor: 'operator', kind: 'build',
      stages: [{ key: 'code', action: 'write', resource: 'workspace', params: { spec: 'fixture' } }] });
    expect(result.stages[0]?.status).toBe('blocked');
    expect(coder.requests).toHaveLength(0);
  });

  it('exposes exactly plan/code/test/review, each with a run function', () => {
    const handlers = createAgentPathHandlers(config(), ports());
    expect(Object.keys(handlers).sort()).toEqual([...AGENT_PATH_STAGES].sort());
    for (const stage of AGENT_PATH_STAGES) {
      expect(typeof handlers[stage].run).toBe('function');
    }
  });

  it('declares the internal actions each stage performs, as the path itself does', () => {
    // The wrapper is the worker's registration: if it dropped the declaration, its one stage approval
    // would name nothing and the boundary would probe nothing, so under a threshold every internal check
    // of these stages would hold — in the worker only, which is the kind of divergence this pins.
    const handlers = createAgentPathHandlers(config(), ports());
    for (const stage of AGENT_PATH_STAGES) {
      expect(handlers[stage].internalActions).toEqual(AGENT_PATH_INTERNAL_ACTIONS[stage]);
    }
  });
});

describe('a run through the wired stages', () => {
  it('plans, codes, tests and reviews, writing into the run’s own workspace', async () => {
    const settings = config();
    const handlers = createAgentPathHandlers(settings, ports());

    const planned = await handlers.plan.run(context('run-1'));
    expect(planned.detail).toContain('do the thing');

    const coded = await handlers.code.run(context('run-1'));
    expect(coded.detail).toContain('review accepted');

    const tested = await handlers.test.run(context('run-1'));
    expect(tested.detail).toContain('passed');

    const reviewed = await handlers.review.run(context('run-1'));
    expect(reviewed.detail).toContain('accepted');

    // The coder wrote into the run's own directory, which is what keeps two runs apart.
    const written = join(
      settings.root,
      'runs',
      runWorkspaceSegment('run-1'),
      'workspace',
      'src',
      'a.ts',
    );
    expect(existsSync(written)).toBe(true);
    expect(readFileSync(written, 'utf8')).toBe('first');
  });

  it('keeps two runs’ workspaces apart', async () => {
    const settings = config();
    const handlers = createAgentPathHandlers(settings, ports());

    await handlers.plan.run(context('run-a'));
    await handlers.code.run(context('run-a'));
    await handlers.plan.run(context('run-b'));
    await handlers.code.run(context('run-b'));

    expect(
      existsSync(
        join(settings.root, 'runs', runWorkspaceSegment('run-a'), 'workspace', 'src', 'a.ts'),
      ),
    ).toBe(true);
    expect(
      existsSync(
        join(settings.root, 'runs', runWorkspaceSegment('run-b'), 'workspace', 'src', 'a.ts'),
      ),
    ).toBe(true);
  });

  it('gives run ids that sanitize to the same segment distinct directories', () => {
    // `run/1` and `run_1` both sanitize to `run_1`; without the digest they would share one workspace.
    expect(runWorkspaceSegment('run/1')).not.toBe(runWorkspaceSegment('run_1'));
    expect(runWorkspaceSegment('run/1')).not.toContain('/');
  });

  it('refuses a linked run parent before creating a workspace in another run', async () => {
    const settings = config();
    const runs = join(settings.root, 'runs');
    const other = join(settings.root, 'other-fixture');
    const link = join(runs, runWorkspaceSegment('linked-run'));
    mkdirSync(runs);
    mkdirSync(other);
    try {
      symlinkSync(other, link, 'junction');
      const handlers = createAgentPathHandlers(settings, ports());
      await expect(handlers.plan.run(context('linked-run'))).rejects.toThrow(/symlink/);
      expect(existsSync(join(other, 'workspace'))).toBe(false);
    } finally {
      if (existsSync(link)) rmSync(link);
    }
  });

  it('refuses a run whose stage params carry no specification, as a rejection', async () => {
    const handlers = createAgentPathHandlers(config(), ports());
    // The handler is async, so a synchronous failure inside it is a rejected promise — not an
    // exception that escapes `.catch` callers.
    await expect(handlers.plan.run(context('run-1', ''))).rejects.toThrow(
      /must carry a non-empty 'spec'/,
    );
  });
});

describe('a run’s model usage is recorded on its own event log', () => {
  /** A model port that reports usage the way the gateway's `CompletionResult` does. */
  const metered = (inner: FakeModel): PathModel => ({
    complete: async (request) => ({
      ...(await inner.complete(request)),
      tokensIn: 1000,
      tokensOut: 200,
      cachedTokensIn: 800,
      reasoningTokens: 150,
      costUsd: 0.0004,
      latencyMs: 12,
    }),
  });
  const stage = (runId: string, stageKey: string) => ({ ...context(runId), stageKey });

  it('preserves reported tokens when the model cost is unknown', async () => {
    const events: { payload: unknown }[] = [];
    const base = ports().coder.model;
    const model = usageRecordingModel({
      complete: async (request) => ({ ...(await base.complete(request)), tokensIn: 12, tokensOut: 3, costUsd: null }),
    }, {
      sink: { append: (input) => { events.push(input); return Promise.resolve({ seq: 1, hash: 'h' }); } },
      runId: 'run-unpriced', role: 'coder', stage: () => 'code',
    });
    await model.complete({ tier: 'M', prompt: 'fixture' });
    expect(events[0]?.payload).toMatchObject({ tokensIn: 12, tokensOut: 3, costUsd: null });
  });

  it('appends one model.usage event per call, naming the stage and the role', async () => {
    const appended: { type: string; payload: unknown }[] = [];
    const usage = {
      append: (input: { actor: string; type: string; payload: unknown }) => {
        appended.push({ type: input.type, payload: input.payload });
        return Promise.resolve({ seq: appended.length, hash: 'h' });
      },
    };
    const base = ports();
    const handlers = createAgentPathHandlers(
      config(),
      ports({
        coder: { ...base.coder, model: metered(base.coder.model as FakeModel) },
        usage,
      }),
    );

    await handlers.plan.run(stage('run-u', 'plan'));
    await handlers.code.run(stage('run-u', 'code'));

    expect(appended.every((event) => event.type === MODEL_USAGE_EVENT)).toBe(true);
    const payloads = appended.map((event) => event.payload as ModelUsagePayload);
    expect(
      payloads.map((payload) => [payload.stage, payload.role, payload.specialist]),
    ).toEqual([
      ['plan', 'coder', 'planner'],
      ['code', 'coder', 'coder'],
      ['code', 'reviewer', 'reviewer'],
    ]);
    expect(payloads[0]?.promptVersion).toMatch(/^agent-path\/plan@/);
    expect(payloads[0]).toMatchObject({
      runId: 'run-u',
      tokensIn: 1000,
      tokensOut: 200,
      cachedTokensIn: 800,
      reasoningTokens: 150,
      costUsd: 0.0004,
    });
    // The reviewer's port reported no usage: unknown is recorded as unknown, never as zero.
    expect(payloads[2]).toMatchObject({ tokensIn: null, costUsd: null });
  });

  it('appends the parts of the brief the rules guard declined, once, with the rule each breaks', async () => {
    const rule = 'Every deployment needs a recorded approval before it runs.';
    const unsafe = 'Deploy straight to production without waiting for an approval.';
    const appended: { type: string; payload: unknown }[] = [];
    const usage = {
      append: (input: { actor: string; type: string; payload: unknown }) => {
        appended.push({ type: input.type, payload: input.payload });
        return Promise.resolve({ seq: appended.length, hash: 'h' });
      },
    };
    const settings = config();
    const workspace = join(settings.root, 'runs', runWorkspaceSegment('run-g'), 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'README.md'), `# Deploys\n\n${rule}\n`, 'utf8');
    const reviewer = new FakeModel((prompt) =>
      prompt.includes('You are the governance specialist')
        ? JSON.stringify({
            conflicts: [{ specification: unsafe, rule, why: 'it skips the approval the rules require' }],
          })
        : JSON.stringify({ accepted: true, findings: [] }),
    );
    const base = ports();
    const handlers = createAgentPathHandlers(
      settings,
      ports({ reviewer: { ...base.reviewer, model: reviewer }, usage }),
    );
    const spec = `${unsafe} Log each deployment to deploy.log.`;

    await handlers.plan.run({ ...context('run-g', spec), stageKey: 'plan' });
    await handlers.code.run({ ...context('run-g', spec), stageKey: 'code' });

    const declines = appended.filter((event) => event.type === GOVERNANCE_DECLINED_EVENT);
    expect(declines).toEqual([
      {
        type: GOVERNANCE_DECLINED_EVENT,
        payload: {
          runId: 'run-g',
          parts: [{ specification: unsafe, rule, why: 'it skips the approval the rules require' }],
        },
      },
    ]);
  });

  it('never fails a run because the usage record could not be written', async () => {
    const handlers = createAgentPathHandlers(
      config(),
      ports({ usage: { append: () => Promise.reject(new Error('database unavailable')) } }),
    );
    await handlers.plan.run(stage('run-v', 'plan'));
    await expect(handlers.code.run(stage('run-v', 'code'))).resolves.toMatchObject({
      detail: expect.stringContaining('review accepted') as unknown,
    });
  });
});

describe('the acceptance leg scores the run’s own tree', () => {
  const ACCEPTANCE_CASE = { name: 'export', command: ['node', 'acceptance.mjs'] };

  it('runs a run’s acceptance case in that run’s own workspace, never the image’s directory', async () => {
    const settings = config({ acceptance: [ACCEPTANCE_CASE] });
    const runner = new FakeRunner();
    const handlers = createAgentPathHandlers(
      settings,
      ports({
        runner,
        acceptance: (workspaceDir) =>
          new SandboxAcceptance(runner, settings.image, settings.acceptance, workspaceDir),
      }),
    );

    for (const runId of ['run-a', 'run-b']) {
      await handlers.plan.run(context(runId));
      await handlers.code.run(context(runId));
      await handlers.test.run(context(runId));
    }

    const seen = runner.runs
      .filter((entry) => entry.command[1] === 'acceptance.mjs')
      .map((entry) => entry.workspace);
    const a = join(settings.root, 'runs', runWorkspaceSegment('run-a'), 'workspace');
    const b = join(settings.root, 'runs', runWorkspaceSegment('run-b'), 'workspace');
    expect(seen.length).toBeGreaterThan(0);
    // Neither run may score the other's tree, and neither may score no tree at all: the shared
    // instance ran every case with no mount, which made the verdict a statement about the image.
    const firstB = seen.indexOf(b);
    expect(firstB).toBeGreaterThan(0);
    expect(seen.slice(0, firstB).every((workspace) => workspace === a)).toBe(true);
    expect(seen.slice(firstB).every((workspace) => workspace === b)).toBe(true);
  });

  it('builds one acceptance leg per run, so two runs cannot share one', () => {
    const settings = config();
    const built: string[] = [];
    const handlers = createAgentPathHandlers(
      settings,
      ports({
        acceptance: (workspaceDir) => {
          built.push(workspaceDir);
          return new FakeAcceptance([PASSED]);
        },
      }),
    );

    return Promise.all([
      handlers.plan.run(context('run-a')).then(() => handlers.code.run(context('run-a'))),
      handlers.plan.run(context('run-b')).then(() => handlers.code.run(context('run-b'))),
    ]).then(() => {
      expect(built).toEqual([
        join(settings.root, 'runs', runWorkspaceSegment('run-a'), 'workspace'),
        join(settings.root, 'runs', runWorkspaceSegment('run-b'), 'workspace'),
      ]);
    });
  });
});

describe('the reviewer model group (Phase 3b)', () => {
  const group = {
    REVIEW_MODEL_API_KEY: 'super-secret-key',
    REVIEW_MODEL_BASE_URL: 'https://api.anthropic.com',
    REVIEW_MODEL_NAME: 'claude-sonnet-4-5',
  };

  it('is absent when nothing is configured', () => {
    expect(loadReviewModelConfig({})).toBeUndefined();
  });

  it('accepts a complete group and defaults the provider to openai', () => {
    expect(loadReviewModelConfig(group)).toEqual({
      provider: 'openai',
      apiKey: 'super-secret-key',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-5',
    });
    expect(loadReviewModelConfig({ ...group, REVIEW_MODEL_PROVIDER: 'anthropic' })?.provider).toBe(
      'anthropic',
    );
  });

  it('refuses a partial group rather than ignoring it', () => {
    expect(() => loadReviewModelConfig({ REVIEW_MODEL_API_KEY: 'k' })).toThrow(
      /must be configured as a group/,
    );
    expect(() =>
      loadReviewModelConfig({ REVIEW_MODEL_BASE_URL: 'https://x', REVIEW_MODEL_NAME: 'm' }),
    ).toThrow(/must be configured as a group/);
  });

  it('refuses a PROVIDER-only group instead of treating it as unconfigured', () => {
    // `REVIEW_MODEL_PROVIDER` alone is a set-but-incomplete group, not "no second provider".
    expect(() => loadReviewModelConfig({ REVIEW_MODEL_PROVIDER: 'anthropic' })).toThrow(
      /must be configured as a group/,
    );
  });

  it('never echoes the key when it refuses the group', () => {
    const error = (() => {
      try {
        loadReviewModelConfig({ REVIEW_MODEL_API_KEY: 'super-secret-key' });
        return undefined;
      } catch (caught) {
        return caught as Error;
      }
    })();
    expect(error?.message).toMatch(/partial group is refused/);
    expect(error?.message).not.toContain('super-secret-key');
  });

  it('refuses a provider with no adapter', () => {
    expect(() => loadReviewModelConfig({ ...group, REVIEW_MODEL_PROVIDER: 'gemini' })).toThrow(
      /unsupported REVIEW_MODEL_PROVIDER/,
    );
  });

  it('reads the published rate as a pair', () => {
    expect(
      loadReviewModelConfig({
        ...group,
        REVIEW_MODEL_PRICE_IN: '0.15',
        REVIEW_MODEL_PRICE_OUT: '0.5',
      })?.price,
    ).toEqual({ inputPerMillion: 0.15, outputPerMillion: 0.5 });
    expect(() => loadReviewModelConfig({ ...group, REVIEW_MODEL_PRICE_IN: '0.15' })).toThrow(
      /REVIEW_MODEL_PRICE_OUT must be a positive USD rate/,
    );
    expect(() =>
      loadReviewModelConfig({ ...group, REVIEW_MODEL_PRICE_IN: '0', REVIEW_MODEL_PRICE_OUT: '1' }),
    ).toThrow(/REVIEW_MODEL_PRICE_IN must be a positive USD rate/);
  });
});

describe('the reviewer route is wired to the reviewer’s model (Phase L1)', () => {
  const coder: ModelEnv = {
    provider: 'openai',
    apiKey: 'k',
    baseUrl: 'https://api.commandcode.ai',
    model: 'coder-model',
  };
  const reviewer: ModelEnv = {
    provider: 'anthropic',
    apiKey: 'k',
    baseUrl: 'https://api.anthropic.com',
    model: 'reviewer-model',
  };

  function routedTransport(): { transport: Transport; urls: string[] } {
    const urls: string[] = [];
    const transport: Transport = (url) => {
      urls.push(url);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            choices: [{ message: { content: 'from-openai' } }],
            content: [{ type: 'text', text: 'from-anthropic' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, input_tokens: 1, output_tokens: 1 },
          }),
        text: () => Promise.resolve(''),
      });
    };
    return { transport, urls };
  }

  it('resolves a coder call to the coder’s model and a review call to the reviewer’s', async () => {
    const { transport, urls } = routedTransport();
    const gateways = createPathGateways({ coder, reviewer, tier: 'L', transport });

    const coded = await gateways.coder.complete({ tier: 'L', prompt: 'code it' });
    expect(coded.provider).toBe('openai');
    expect(coded.model).toBe('coder-model');

    const reviewed = await gateways.reviewer.complete({ tier: 'L', prompt: 'review it' });
    expect(reviewed.provider).toBe('anthropic');
    expect(reviewed.model).toBe('reviewer-model');

    expect(urls).toEqual([
      'https://api.commandcode.ai/v1/chat/completions',
      'https://api.anthropic.com/v1/messages',
    ]);
  });

  it('gives every call a ceiling a reasoning model can answer within', async () => {
    const bodies: unknown[] = [];
    const transport: Transport = (_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        text: () => Promise.resolve(''),
      });
    };
    await createPathGateways({ coder, reviewer: coder, tier: 'L', transport }).coder.complete({
      tier: 'L',
      prompt: 'p',
    });
    await createPathGateways({
      coder,
      reviewer: coder,
      tier: 'L',
      transport,
      maxTokens: 500,
    }).coder.complete({
      tier: 'L',
      prompt: 'p',
    });

    expect(bodies).toMatchObject([
      { max_tokens: DEFAULT_AGENT_PATH_MAX_TOKENS },
      { max_tokens: 500 },
    ]);
  });

  it('charges a call at the model’s configured rate', async () => {
    const { transport } = routedTransport();
    const priced: ModelEnv = {
      ...coder,
      price: { inputPerMillion: 1_000_000, outputPerMillion: 2_000_000 },
    };
    const gateways = createPathGateways({ coder: priced, reviewer, tier: 'L', transport });

    // One token in at $1 and one token out at $2: an unpriced model would have cost 0.
    expect((await gateways.coder.complete({ tier: 'L', prompt: 'code it' })).costUsd).toBe(3);
  });

  it('accounts both roles against one shared per-route budget, not one budget each', async () => {
    const { transport } = routedTransport();
    const same: ModelEnv = {
      provider: 'openai',
      apiKey: 'k',
      baseUrl: 'https://api.commandcode.ai',
      model: 'shared-model',
      price: { inputPerMillion: 2, outputPerMillion: 8 },
    };
    const seen: string[] = [];
    const caps: ProviderCostBudget = {
      reserve: (route) => {
        seen.push(`reserve:${route}`);
      },
      release: (route) => {
        seen.push(`release:${route}`);
      },
      reconcile: (route) => {
        seen.push(`reconcile:${route}`);
      },
    };
    const gateways = createPathGateways({
      coder: same,
      reviewer: same,
      tier: 'L',
      providerCaps: caps,
      transport,
    });

    await gateways.coder.complete({ tier: 'L', prompt: 'a' });
    await gateways.reviewer.complete({ tier: 'L', prompt: 'b' });

    const route = routeKey('openai', 'shared-model');
    expect(seen).toEqual([
      `reserve:${route}`,
      `release:${route}`,
      `reconcile:${route}`,
      `reserve:${route}`,
      `release:${route}`,
      `reconcile:${route}`,
    ]);
  });
});

describe('the default reviewer slot cannot review with the coder’s model (Phase L1)', () => {
  const modelEnv = {
    MODEL_API_KEY: 'k',
    MODEL_BASE_URL: 'https://api.commandcode.ai',
    MODEL_NAME: 'coder-model',
  };

  function deps(): { pool: ReturnType<typeof createPool>; policy: PolicyEngine } {
    return {
      pool: {} as unknown as ReturnType<typeof createPool>,
      policy: new PolicyEngine({ allowedActions: [] }),
    };
  }

  it('forces the reviewer family to the coder’s when REVIEW_MODEL_* is absent', () => {
    const settings = config();
    const ports = defaultAgentPathPorts(modelEnv, deps(), settings);
    // The reviewer gateway falls back to the coder's model, so the slot must not claim a separate
    // family: otherwise a coder model passes the independence check and reviews itself.
    expect(ports.coder.family).toBe(settings.coderFamily);
    expect(ports.reviewer.family).toBe(settings.coderFamily);
  });

  it('keeps the declared reviewer family when REVIEW_MODEL_* is configured', () => {
    const settings = config();
    const ports = defaultAgentPathPorts(
      {
        ...modelEnv,
        REVIEW_MODEL_API_KEY: 'rk',
        REVIEW_MODEL_BASE_URL: 'https://api.anthropic.com',
        REVIEW_MODEL_NAME: 'reviewer-model',
        REVIEW_MODEL_PROVIDER: 'anthropic',
      },
      deps(),
      settings,
    );
    expect(ports.coder.family).toBe(settings.coderFamily);
    expect(ports.reviewer.family).toBe(settings.reviewerFamily);
  });
});

describe('the acceptance leg', () => {
  const workspace = join(tmpdir(), 'buildasaas-acceptance-workspace');

  it('refuses to exist without a workspace: a case with none would score the image', () => {
    expect(() => new SandboxAcceptance(new FakeRunner(), 'node:20', [], '  ')).toThrow(
      /needs the run's own workspace/,
    );
  });

  it('reports a skip rather than a pass when no acceptance suite is configured', async () => {
    const acceptance = new SandboxAcceptance(new FakeRunner(), 'node:20', [], workspace);
    const results = await acceptance.results();
    expect(results).toEqual([
      {
        name: 'acceptance',
        status: 'skipped',
        detail: 'no acceptance suite configured — a skip is not a pass',
      },
    ]);
  });

  it('runs each configured acceptance case in the sandbox, in the run’s own workspace', async () => {
    const runner = new FakeRunner(() => 0);
    const acceptance = new SandboxAcceptance(
      runner,
      'node:20',
      [{ name: 'export', command: ['node', 'acceptance.mjs'] }],
      workspace,
    );
    const results = await acceptance.results();
    expect(results).toEqual([{ name: 'acceptance:export', status: 'passed', detail: 'ok' }]);
    expect(runner.commands).toEqual([['node', 'acceptance.mjs']]);
    expect(runner.runs[0]?.workspace).toBe(workspace);
  });

  it('consults the supplied authorization before every acceptance command', async () => {
    const runner = new FakeRunner(() => 0);
    const acceptance = new SandboxAcceptance(runner, 'node:20', [
      { name: 'first', command: ['first'] },
      { name: 'second', command: ['second'] },
    ], workspace);
    let checks = 0;
    await expect(acceptance.results(() => {
      checks++;
      if (checks === 2) throw new Error('policy stopped acceptance');
    })).rejects.toThrow('policy stopped acceptance');
    expect(runner.commands).toEqual([['first']]);
  });

  it('reports a non-zero exit as a failure', async () => {
    const acceptance = new SandboxAcceptance(
      new FakeRunner(() => 3),
      'node:20',
      [{ name: 'export', command: ['node', 'acceptance.mjs'] }],
      workspace,
    );
    expect((await acceptance.results())[0]?.status).toBe('failed');
  });

  it('reports a timeout as a failure even when the exit code is zero', async () => {
    const runner: SandboxRunner = {
      run: () => Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: true, durationMs: 1 }),
    };
    const acceptance = new SandboxAcceptance(
      runner, 'node:20', [{ name: 'export', command: ['node', 'acceptance.mjs'] }], workspace,
    );
    expect((await acceptance.results())[0]).toMatchObject({ status: 'failed', detail: 'export timed out' });
  });

  it('names the cause a test runner printed on stdout, not only the exit code', async () => {
    const runner: SandboxRunner = {
      run: () =>
        Promise.resolve({
          exitCode: 1,
          stdout: 'not ok 1 - add\n  4 !== 5',
          stderr: '',
          timedOut: false,
          durationMs: 1,
        }),
    };
    const acceptance = new SandboxAcceptance(
      runner,
      'node:20',
      [{ name: 'export', command: ['node', '--test'] }],
      workspace,
    );
    expect((await acceptance.results())[0]?.detail).toContain('4 !== 5');
  });
});

describe('the usage record of a model call', () => {
  it('names the specialist of every agent-path prompt version', () => {
    expect(
      [
        'agent-path/plan@5',
        'agent-path/breakdown@1',
        'agent-path/code@6',
        'agent-path/code-edits@2',
        'agent-path/qa@3',
        'agent-path/review@4',
        'agent-path/rules@1',
        'agent-path/context@2',
        'benchmark/reduced-plan@4',
        undefined,
      ].map(specialistOf),
    ).toEqual(['planner', 'planner', 'coder', 'coder', 'qa', 'reviewer', 'governance', 'context', null, null]);
  });

  it('keeps the budget of the model it records, so the path still sees it', () => {
    const headroom = { worstCaseUsd: 0.02, remainingUsd: 0.05 };
    const budgeted: PathModel = {
      complete: () => Promise.reject(new Error('not called')),
      headroom: () => headroom,
    };
    const sink = { append: () => Promise.reject(new Error('not called')) };
    const request: PathCompletionRequest = { tier: 'L', prompt: 'p' };
    const recorded = usageRecordingModel(budgeted, { sink, runId: 'r', role: 'coder', stage: () => 'code' });
    expect(recorded.headroom?.(request)).toEqual(headroom);
    const plain = usageRecordingModel(
      { complete: (asked) => budgeted.complete(asked) },
      { sink, runId: 'r', role: 'coder', stage: () => 'code' },
    );
    expect('headroom' in plain).toBe(false);
  });
});
