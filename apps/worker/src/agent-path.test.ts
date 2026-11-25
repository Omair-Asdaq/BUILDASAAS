import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { createPool } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { Tracer } from '@buildasaas/observability';
import type { Span } from '@buildasaas/observability';
import { routeKey } from '@buildasaas/model-gateway';
import type { ProviderCostBudget, Transport } from '@buildasaas/model-gateway';
import {
  InMemoryEffectLedger,
  InMemoryEventSink,
  InMemoryRunStore,
  NO_PROVENANCE,
  ROUTER_V1,
  RunExecutor,
  StageOutcome,
} from '@buildasaas/runtime';
import type {
  AcceptancePort,
  CheckResult,
  PathCompletion,
  PathCompletionRequest,
  PathModel,
  RunRequest,
} from '@buildasaas/runtime';
import { productStages } from '@buildasaas/contracts';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, describe, expect, it } from 'vitest';

import type { ScopeResolver } from './adopted-scope.js';
import { ARTIFACTS_FILE } from './artifact-file.js';

import {
  AGENT_PATH_STAGES,
  agentPathRunnerConfig,
  DEFAULT_AGENT_PATH_MAX_TOKENS,
  SandboxAcceptance,
  createAgentPathHandlers,
  createPathGateways,
  defaultAgentPathPorts,
  createWorkerModelGateways,
  egressRunnerConfig,
  loadAgentPathWorkerConfig,
  loadReviewModelConfig,
  MODEL_USAGE_EVENT,
  ORCHESTRATION_OUTCOME_EVENT,
  runWorkspaceSegment,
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
  constructor(private readonly reply: (prompt: string) => string) {}

  complete(request: PathCompletionRequest): Promise<PathCompletion> {
    this.prompts.push(request.prompt);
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
    policy: new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec'] }),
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
    expect(parsed?.budgetUsd).toBeUndefined();
  });

  it('parses a per-run budget and refuses a non-positive or non-finite value', () => {
    const base = {
      AGENT_PATH_ROOT: '.',
      AGENT_PATH_IMAGE: 'node:20',
      AGENT_PATH_CHECKS: '[{"name":"build","command":["node","--test"]}]',
      AGENT_PATH_CODER_FAMILY: 'family-a',
      AGENT_PATH_REVIEWER_FAMILY: 'family-b',
    };
    expect(loadAgentPathWorkerConfig({ ...base, AGENT_PATH_BUDGET_USD: '2.50' })?.budgetUsd).toBe(2.5);
    for (const invalid of ['0', '-1', 'NaN', 'Infinity']) {
      expect(() => loadAgentPathWorkerConfig({ ...base, AGENT_PATH_BUDGET_USD: invalid })).toThrow(
        /AGENT_PATH_BUDGET_USD must be a positive number/,
      );
    }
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

  it('takes the adaptive path by default, routing by router@1 or a named rules file, and the fixed path only when asked', () => {
    const base = {
      AGENT_PATH_ROOT: '.',
      AGENT_PATH_IMAGE: 'node:20',
      AGENT_PATH_CHECKS: '[{"name":"build","command":["pnpm","build"]}]',
      AGENT_PATH_CODER_FAMILY: 'a',
      AGENT_PATH_REVIEWER_FAMILY: 'b',
    };
    expect(loadAgentPathWorkerConfig(base)?.adaptive?.router).toEqual(ROUTER_V1);
    expect(
      loadAgentPathWorkerConfig({ ...base, AGENT_PATH_ORCHESTRATION: 'fixed' })?.adaptive,
    ).toBeUndefined();
    expect(
      loadAgentPathWorkerConfig({ ...base, AGENT_PATH_ORCHESTRATION: 'adaptive' })?.adaptive
        ?.router,
    ).toEqual(ROUTER_V1);

    const rules = join(root(), 'rules.json');
    writeFileSync(rules, JSON.stringify({ ...ROUTER_V1, version: 'router@ops' }), 'utf8');
    expect(
      loadAgentPathWorkerConfig({
        ...base,
        AGENT_PATH_ORCHESTRATION: 'adaptive',
        AGENT_PATH_ROUTER_RULES: rules,
      })?.adaptive?.router.version,
    ).toBe('router@ops');

    expect(() => loadAgentPathWorkerConfig({ ...base, AGENT_PATH_ORCHESTRATION: 'smart' })).toThrow(
      /AGENT_PATH_ORCHESTRATION must be fixed or adaptive/,
    );
    // A rules file alone selects the adaptive path, because adaptive is the default.
    expect(
      loadAgentPathWorkerConfig({ ...base, AGENT_PATH_ROUTER_RULES: rules })?.adaptive?.router.version,
    ).toBe('router@ops');
    expect(() =>
      loadAgentPathWorkerConfig({
        ...base,
        AGENT_PATH_ORCHESTRATION: 'fixed',
        AGENT_PATH_ROUTER_RULES: rules,
      }),
    ).toThrow(/the fixed path does not route/);
    const incomplete = join(root(), 'incomplete.json');
    writeFileSync(incomplete, JSON.stringify({ version: 'router@half' }), 'utf8');
    expect(() =>
      loadAgentPathWorkerConfig({
        ...base,
        AGENT_PATH_ORCHESTRATION: 'adaptive',
        AGENT_PATH_ROUTER_RULES: incomplete,
      }),
    ).toThrow(/router rules/);
  });

  it('parses on-demand skills, and refuses a dead one at boot', () => {
    const base = {
      AGENT_PATH_ROOT: '.',
      AGENT_PATH_IMAGE: 'node:20',
      AGENT_PATH_CHECKS: '[{"name":"build","command":["true"]}]',
      AGENT_PATH_CODER_FAMILY: 'a',
      AGENT_PATH_REVIEWER_FAMILY: 'b',
    };
    const skills = loadAgentPathWorkerConfig({
      ...base,
      AGENT_PATH_SKILLS: JSON.stringify([
        { name: 'reconcile', triggers: ['schedule'], content: 'Reconcile every input.' },
      ]),
    })?.skills;
    expect(skills).toEqual([
      { name: 'reconcile', triggers: ['schedule'], content: 'Reconcile every input.' },
    ]);
    expect(loadAgentPathWorkerConfig(base)?.skills).toBeUndefined();
    expect(() =>
      loadAgentPathWorkerConfig({ ...base, AGENT_PATH_SKILLS: 'not json' }),
    ).toThrow(/AGENT_PATH_SKILLS must be a JSON array/);
    expect(() =>
      loadAgentPathWorkerConfig({
        ...base,
        AGENT_PATH_SKILLS: JSON.stringify([{ name: 'dead', triggers: [], content: 'x' }]),
      }),
    ).toThrow(/needs a non-empty triggers/);
    expect(() =>
      loadAgentPathWorkerConfig({
        ...base,
        AGENT_PATH_SKILLS: JSON.stringify([
          { name: 'x', triggers: ['a'], content: 'x' },
          { name: 'x', triggers: ['b'], content: 'y' },
        ]),
      }),
    ).toThrow(/declared twice/);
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
  it('exposes exactly plan/code/test/review, each with a run function', () => {
    const handlers = createAgentPathHandlers(config(), ports());
    expect(Object.keys(handlers).sort()).toEqual([...AGENT_PATH_STAGES].sort());
    for (const stage of AGENT_PATH_STAGES) {
      expect(typeof handlers[stage].run).toBe('function');
    }
  });
});

describe('a run through the wired stages', () => {
  it('routes queued work by its recorded product, independently of the active root and stage params', async () => {
    const first = root();
    const second = root();
    const settings = config({ root: second, projectRoots: { first, second } });
    expect(agentPathRunnerConfig(settings, join(first, 'runs', 'a', 'workspace')).workspaceRoot).toBe(first);
    expect(agentPathRunnerConfig(settings, join(second, 'runs', 'b', 'workspace')).workspaceRoot).toBe(second);
    expect(() => agentPathRunnerConfig(settings, join(root(), 'unregistered'))).toThrow(/no registered project/);
    const handlers = createAgentPathHandlers(settings, ports());
    const stage = { ...context('queued-a'), productId: 'first', params: { spec: 'build A', projectId: 'second' } };
    await handlers.plan.run(stage);
    await handlers.code.run(stage);
    expect(readFileSync(join(first, 'runs', runWorkspaceSegment('queued-a'), 'workspace', 'src', 'a.ts'), 'utf8')).toBe('first');
    expect(existsSync(join(second, 'runs', runWorkspaceSegment('queued-a')))).toBe(false);
    await expect(handlers.plan.run({ ...context('unknown'), productId: 'unknown' })).rejects.toThrow(/no registered workspace/);
    await expect(handlers.plan.run({ ...context('missing'), params: { spec: 'build', projectId: 'first' } })).rejects.toThrow(/no registered workspace/);
  });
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

  it('runs the no-research arm through the normal executor and gets past planning on the provided brief', async () => {
    const settings = config();
    const handlers = createAgentPathHandlers(settings, ports());
    const spec = 'build a small invoice API with an approval step and tests';
    // The ablation is decided at the run builder: no research stage is scheduled, and the build reads
    // the provided typed brief as `params.spec` (not an adopted scope from a research run that never
    // happened). Without one of those two, the builder refuses.
    const stages = productStages(
      { goal: 'find invoicing pains', market: 'invoicing' },
      { research: false, spec },
    );
    expect(stages.map((entry) => entry.key)).toEqual(['plan', 'code', 'test', 'review']);
    expect(stages.every((entry) => entry.params?.spec === spec)).toBe(true);
    expect(stages.some((entry) => entry.params?.adoptedScope === true)).toBe(false);
    expect(() =>
      productStages({ goal: 'find invoicing pains', market: 'invoicing' }, { research: false }),
    ).toThrow(/typed brief|approved existing scope/);

    const sink = new InMemoryEventSink();
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: sink,
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: { ...handlers },
      resolveProvenance: NO_PROVENANCE,
    });
    const result = await executor.execute({
      runId: 'run-no-research',
      actor: 'test',
      kind: 'product',
      // The contracts type keeps `params` optional; the executor requires it. Every stage the builder
      // produces carries one, so the default is never used.
      stages: stages.map((entry) => ({ ...entry, params: entry.params ?? {} })) as RunRequest['stages'],
    });
    expect(result.stages.map((entry) => [entry.key, entry.status])).toEqual([
      ['plan', 'succeeded'],
      ['code', 'succeeded'],
      ['test', 'succeeded'],
      ['review', 'succeeded'],
    ]);
    expect(result.stages.find((entry) => entry.key === 'plan')?.detail).toContain('do the thing');
    expect(sink.types()).toContain('run.finished');
  });

  it('routes a run under configuration D: a typed plan, and a small task accepted on its checks unreviewed', async () => {
    const coder = new FakeModel((prompt) =>
      prompt.includes('Decompose') ? '1. do the thing' : patch('first'),
    );
    const reviewer = new FakeModel(() => JSON.stringify({ accepted: true, findings: [] }));
    const handlers = createAgentPathHandlers(
      config({ adaptive: { router: ROUTER_V1 } }),
      ports({
        coder: { family: 'family-a', tier: 'L', model: coder },
        reviewer: { family: 'family-b', tier: 'L', model: reviewer },
      }),
    );
    await handlers.plan.run(context('run-d'));
    // The planner was asked for a typed plan, which the fixed path never asks for.
    expect(coder.prompts[0]).toContain('"filesToChange"');
    await handlers.code.run(context('run-d'));
    // router@1 sends a small, plain task to `direct`: green checks accept it, and no reviewer is called.
    expect(reviewer.prompts).toHaveLength(0);
  });

  it('appends a D run’s outcome record when its review passes, and none for a fixed run', async () => {
    const appended: { type: string; payload: unknown }[] = [];
    const outcomes = {
      append: (event: { type: string; payload: unknown }) => {
        appended.push(event);
        return Promise.resolve({ seq: appended.length, hash: 'h' });
      },
    };
    const adaptive = createAgentPathHandlers(
      config({ adaptive: { router: ROUTER_V1 } }),
      ports({ outcomes }),
    );
    for (const stage of AGENT_PATH_STAGES) {
      await adaptive[stage].run(context('run-o'));
    }
    expect(appended).toHaveLength(1);
    expect(appended[0]?.type).toBe(ORCHESTRATION_OUTCOME_EVENT);
    expect(appended[0]?.payload).toMatchObject({
      runId: 'run-o',
      routerVersion: 'router@1',
      outcome: 'succeeded',
      correct: null,
      failureCause: null,
      split: 'production',
      stagesRun: ['plan', 'code', 'test', 'review'],
    });

    const fixed = createAgentPathHandlers(config(), ports({ outcomes }));
    for (const stage of AGENT_PATH_STAGES) {
      await fixed[stage].run(context('run-p'));
    }
    expect(appended).toHaveLength(1);
  });

  it('never fails a D run because its outcome record could not be written', async () => {
    const handlers = createAgentPathHandlers(
      config({ adaptive: { router: ROUTER_V1 } }),
      ports({ outcomes: { append: () => Promise.reject(new Error('database unavailable')) } }),
    );
    for (const stage of AGENT_PATH_STAGES) {
      await expect(handlers[stage].run(context('run-q'))).resolves.toBeDefined();
    }
  });

  it('appends the outcome a D run’s stage declares when it ends the run, with its reason', async () => {
    const appended: { type: string; payload: unknown }[] = [];
    const outcomes = {
      append: (event: { type: string; payload: unknown }) => {
        appended.push(event);
        return Promise.resolve({ seq: appended.length, hash: 'h' });
      },
    };
    const handlers = createAgentPathHandlers(
      config({ adaptive: { router: ROUTER_V1 } }),
      ports({ outcomes, runner: new FakeRunner(() => 1) }),
    );
    await handlers.plan.run(context('run-x'));
    const thrown = await handlers.code.run(context('run-x')).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(StageOutcome);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.payload).toMatchObject({
      runId: 'run-x',
      outcome: (thrown as StageOutcome).outcome,
      failureCause: (thrown as StageOutcome).message,
      stagesRun: ['plan', 'code'],
    });
  });

  it('resumes a D run’s recorded plan after a restart, and records a fixed run’s plan too', async () => {
    const settings = config({ adaptive: { router: ROUTER_V1 } });
    const planner = new FakeModel(() => '1. rename the export helper');
    await createAgentPathHandlers(
      settings,
      ports({ coder: { family: 'family-a', tier: 'L', model: planner } }),
    ).plan.run(context('run-r'));
    const runRoot = join(settings.root, 'runs', runWorkspaceSegment('run-r'));
    expect(existsSync(join(runRoot, ARTIFACTS_FILE))).toBe(true);

    // A new set of handlers is a restarted worker: the session is gone, the record beside the workspace is not.
    const coder = new FakeModel(() => patch('first'));
    await createAgentPathHandlers(
      settings,
      ports({ coder: { family: 'family-a', tier: 'L', model: coder } }),
    ).code.run(context('run-r'));
    expect(coder.prompts[0]).toContain('1. rename the export helper');

    const fixed = config();
    await createAgentPathHandlers(fixed, ports()).plan.run(context('run-f'));
    expect(existsSync(join(fixed.root, 'runs', runWorkspaceSegment('run-f'), ARTIFACTS_FILE))).toBe(
      true,
    );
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

  it('refuses a run whose stage params carry no specification, as a rejection', async () => {
    const handlers = createAgentPathHandlers(config(), ports());
    // The handler is async, so a synchronous failure inside it is a rejected promise — not an
    // exception that escapes `.catch` callers.
    await expect(handlers.plan.run(context('run-1', ''))).rejects.toThrow(
      /must carry a non-empty 'spec'/,
    );
  });
});

describe('a run that builds from an adopted research scope', () => {
  const BRIEF = '# Quick invoices\n\n1. Create an invoice from a saved client in one step.';
  const adopted = (runId: string): ScopeResolver & { asked: string[] } => {
    const asked: string[] = [];
    return {
      asked,
      resolve: (scopeRun) => {
        asked.push(scopeRun);
        return scopeRun === runId
          ? Promise.resolve({ runId, title: 'Quick invoices', brief: BRIEF })
          : Promise.reject(new StageOutcome('failed', `no adopted scope on run '${scopeRun}'`));
      },
    };
  };
  const scoped = (runId: string, params: Record<string, unknown>) => ({
    runId,
    stageKey: 'plan',
    params,
    span: span(),
  });

  it('plans from the approved brief of its own run when no scopeRun is named', async () => {
    const coder = new FakeModel((prompt) =>
      prompt.includes('Decompose') ? '1. invoices' : patch('x'),
    );
    const scopes = adopted('run-p');
    const handlers = createAgentPathHandlers(
      config(),
      ports({ coder: { family: 'family-a', tier: 'L', model: coder }, scopes }),
    );

    await handlers.plan.run(scoped('run-p', { adoptedScope: true }));

    expect(scopes.asked).toEqual(['run-p']);
    expect(
      coder.prompts.some((prompt) => prompt.includes('Create an invoice from a saved client')),
    ).toBe(true);
  });

  it('reads another run’s brief when scopeRun names it', async () => {
    const scopes = adopted('run-research');
    const handlers = createAgentPathHandlers(config(), ports({ scopes }));

    await handlers.plan.run(scoped('run-build', { adoptedScope: true, scopeRun: 'run-research' }));

    expect(scopes.asked).toEqual(['run-research']);
  });

  it('refuses to build when the scope was never approved, with no workspace written', async () => {
    const settings = config();
    const handlers = createAgentPathHandlers(settings, ports({ scopes: adopted('someone-else') }));

    const refused = await handlers.plan
      .run(scoped('run-q', { adoptedScope: true }))
      .catch((caught: unknown) => caught);

    expect((refused as StageOutcome).outcome).toBe('failed');
    expect(existsSync(join(settings.root, 'runs', runWorkspaceSegment('run-q')))).toBe(false);
  });

  it('refuses a run that carries both a spec and an adopted scope, and a worker with no ledger', async () => {
    const both = await createAgentPathHandlers(config(), ports({ scopes: adopted('run-b') }))
      .plan.run(scoped('run-b', { adoptedScope: true, spec: 'something else entirely' }))
      .catch((caught: unknown) => caught);
    expect((both as StageOutcome).message).toMatch(/both a 'spec' and 'adoptedScope'/);

    const noLedger = await createAgentPathHandlers(config(), ports())
      .plan.run(scoped('run-n', { adoptedScope: true }))
      .catch((caught: unknown) => caught);
    expect((noLedger as StageOutcome).message).toMatch(/no scope ledger/);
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
    expect(payloads.map((payload) => [payload.stage, payload.role, payload.specialist])).toEqual([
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
        json: () => Promise.resolve({ choices: [{ message: { content: 'ok' } }], usage: {} }),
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

  it('reports a non-zero exit as a failure', async () => {
    const acceptance = new SandboxAcceptance(
      new FakeRunner(() => 3),
      'node:20',
      [{ name: 'export', command: ['node', 'acceptance.mjs'] }],
      workspace,
    );
    expect((await acceptance.results())[0]?.status).toBe('failed');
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
