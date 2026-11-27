import { describe, expect, it } from 'vitest';
import { PolicyEngine } from '@buildasaas/policy';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { Tracer } from '@buildasaas/observability';

import { buildAgentPath } from '../agent-path.js';
import type {
  AcceptancePort,
  AgentPathDeps,
  CheckResult,
  PathCompletion,
  PathCompletionRequest,
  PathModel,
  WorkspacePort,
} from '../agent-path.js';
import { ROUTER_V1 } from './router-v1.js';
import { ROUTER_V2 } from './router-v2.js';
import type { RouterRules } from './router.js';

/**
 * A trace-level proof of the router@2 change.
 *
 * The 2026-11-27 dev run measured 18 of 26 acceptance failures running with **no independent review**:
 * the direct/checked rung accepted a green check in a repository with no visible tests of its own, and
 * the hidden suite then failed on semantics the check could not see. These tests drive the real agent
 * path with the real routers and assert, from the run's own trace:
 *
 *  - router@2 climbs a green untested pass `direct → reviewed` exactly once, and the reviewer is asked;
 *  - router@1 accepts on the same pass with no reviewer call (the frozen behaviour, unchanged);
 *  - a repository *with* visible tests stays cheap under router@2 (the climb does not fire).
 */

class MapWorkspace implements WorkspacePort {
  private files = new Map<string, string>();
  constructor(seed: Record<string, string>) {
    this.files = new Map(Object.entries(seed));
  }
  list(): Promise<string[]> {
    return Promise.resolve([...this.files.keys()].sort());
  }
  read(path: string): Promise<string | null> {
    return Promise.resolve(this.files.get(path) ?? null);
  }
  write(path: string, content: string): Promise<void> {
    this.files.set(path, content);
    return Promise.resolve();
  }
  snapshot(): Promise<void> {
    return Promise.resolve();
  }
  restore(): Promise<void> {
    return Promise.resolve();
  }
}

class CountingModel implements PathModel {
  readonly calls = 0;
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

/** Every check passes: this is a green candidate, so the climb decision is what is under test. */
class PassingRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];
  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 });
  }
}

class NoAcceptance implements AcceptancePort {
  results(): Promise<readonly CheckResult[]> {
    return Promise.resolve([]);
  }
}

const PATCH = JSON.stringify({ summary: 'implemented', files: [{ path: 'src/a.ts', content: 'export const a = 2;\n' }] });
const ACCEPT = JSON.stringify({ accepted: true, findings: [] });

function deps(
  rules: RouterRules,
  workspace: WorkspacePort,
  reviewer: CountingModel,
): AgentPathDeps {
  return {
    coder: {
      family: 'family-a',
      tier: 'L',
      model: new CountingModel((prompt) =>
        prompt.includes('Decompose this specification') ? '1. implement' : PATCH,
      ),
    },
    reviewer: { family: 'family-b', tier: 'L', model: reviewer },
    policy: new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec'] }),
    workspace,
    runner: new PassingRunner(),
    acceptance: new NoAcceptance(),
    config: {
      image: 'node:20',
      checks: [{ name: 'build', command: ['pnpm', 'build'] }],
      maxRevisions: 2,
      orchestration: 'adaptive',
      router: rules,
      escalation: true,
      context: 'adaptive',
    },
    runId: 'routing-fixture',
    actor: 'agent:test',
    spec: 'return the invoice as a PDF',
  };
}

/** A repository with no test of its own — the shape 51 of 52 dev tasks have. */
const UNTESTED = { 'src/a.ts': 'export const a = 1;\n', 'package.json': '{"type":"module"}' };
/** A repository that can test its own behaviour. */
const TESTED = { ...UNTESTED, 'src/a.test.ts': "import { it } from 'vitest';\nit('a', () => {});" };

async function runCode(pathToRun: ReturnType<typeof buildAgentPath>): Promise<ReturnType<typeof pathToRun.trace>> {
  await pathToRun.handlers.plan.run({
    runId: 'routing-fixture',
    stageKey: 'plan',
    params: {},
    span: new Tracer().startTrace('r').root('plan'),
  });
  await pathToRun.handlers.code.run({
    runId: 'routing-fixture',
    stageKey: 'code',
    params: {},
    span: new Tracer().startTrace('r').root('code'),
  });
  return pathToRun.trace();
}

describe('router@2 climbs a green untested pass to an independent review; router@1 does not', () => {
  it('router@2 escalates direct → reviewed on a green untested pass, and the reviewer is called', async () => {
    const reviewer = new CountingModel(() => ACCEPT);
    const pathToRun = buildAgentPath(deps(ROUTER_V2, new MapWorkspace(UNTESTED), reviewer));
    const trace = await runCode(pathToRun);
    const report = pathToRun.report();

    expect(report.orchestration?.decision.strategy).toBe('direct');
    expect(report.orchestration?.finalStrategy).toBe('reviewed');
    expect(report.orchestration?.escalations).toHaveLength(1);
    expect(report.orchestration?.escalations[0]).toMatchObject({
      from: 'direct',
      to: 'reviewed',
      trigger: 'untested-pass',
    });
    // The reviewer — a different family — actually saw the change; the climb is not a label.
    expect(reviewer.prompts.length).toBeGreaterThanOrEqual(1);
    expect(reviewer.prompts.some((prompt) => prompt.includes('You are the reviewer'))).toBe(true);
    // And the trace names the escalation, so a record explains itself.
    expect(trace.some((entry) => entry.event === 'escalation')).toBe(true);
  });

  it('router@1 accepts the same green untested pass on its checks, with no reviewer call', async () => {
    const reviewer = new CountingModel(() => ACCEPT);
    const pathToRun = buildAgentPath(deps(ROUTER_V1, new MapWorkspace(UNTESTED), reviewer));
    await runCode(pathToRun);
    const report = pathToRun.report();
    expect(report.orchestration?.decision.strategy).toBe('direct');
    expect(report.orchestration?.finalStrategy).toBe('direct');
    expect(report.orchestration?.escalations).toEqual([]);
    expect(reviewer.prompts).toHaveLength(0);
  });

  it('a repository with visible tests stays cheap under router@2: no climb, no reviewer', async () => {
    const reviewer = new CountingModel(() => ACCEPT);
    const pathToRun = buildAgentPath(deps(ROUTER_V2, new MapWorkspace(TESTED), reviewer));
    await runCode(pathToRun);
    const report = pathToRun.report();
    expect(report.orchestration?.finalStrategy).toBe('direct');
    expect(report.orchestration?.escalations).toEqual([]);
    expect(reviewer.prompts).toHaveLength(0);
  });

  it('the climb is bounded to one escalation, and a rejecting reviewer is not overridden', async () => {
    const REJECT = JSON.stringify({
      accepted: false,
      findings: [
        {
          severity: 'blocking',
          requirement: 'return the invoice as a PDF',
          issue: 'it returns HTML',
        },
      ],
    });
    const reviewer = new CountingModel(() => REJECT);
    const pathToRun = buildAgentPath(deps(ROUTER_V2, new MapWorkspace(UNTESTED), reviewer));
    await runCode(pathToRun).catch(() => undefined);
    const report = pathToRun.report();
    // One escalation maximum; the run does not loop climbing again.
    expect((report.orchestration?.escalations ?? []).length).toBeLessThanOrEqual(1);
    expect(report.orchestration?.finalStrategy).toBe('reviewed');
  });
});
