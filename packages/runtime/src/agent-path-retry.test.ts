import { describe, expect, it } from 'vitest';
import { PolicyEngine } from '@buildasaas/policy';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { Tracer } from '@buildasaas/observability';

import {
  TRANSIENT_REPLAY_LIMIT,
  agentPathShorterPlanPrompt,
  buildAgentPath,
  checkFailureKind,
  isTransientFailure,
  replayTransientFailures,
} from './agent-path.js';
import type {
  AcceptancePort,
  AgentPathDeps,
  CheckResult,
  PathCompletion,
  PathCompletionRequest,
  PathModel,
  WorkspacePort,
} from './agent-path.js';

/** A workspace that holds a map; nothing touches the disk. */
class MemoryWorkspace implements WorkspacePort {
  private files = new Map<string, string>();
  constructor(seed: Record<string, string> = {}) {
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

/** A model whose reply is a pure function of the call index. */
class ScriptedModel implements PathModel {
  readonly calls: string[] = [];
  constructor(private readonly reply: (prompt: string, call: number) => string) {}
  complete(request: PathCompletionRequest): Promise<PathCompletion> {
    const call = this.calls.length;
    this.calls.push(request.prompt);
    return Promise.resolve({
      text: this.reply(request.prompt, call),
      provider: 'fake',
      model: 'fake-1',
      cached: false,
      finishReason: null,
    });
  }
}

/** A sandbox whose results are a script; the last one repeats once the script runs out. */
class ScriptedRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];
  constructor(private readonly script: readonly Partial<SandboxRunResult>[]) {}
  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    const step = this.script[Math.min(this.requests.length - 1, this.script.length - 1)] ?? {};
    return Promise.resolve({
      exitCode: step.exitCode ?? 0,
      stdout: step.stdout ?? (step.exitCode === 0 ? 'ok' : ''),
      stderr: step.stderr ?? '',
      timedOut: step.timedOut ?? false,
      durationMs: 1,
    });
  }
}

class NoAcceptance implements AcceptancePort {
  results(): Promise<readonly CheckResult[]> {
    return Promise.resolve([]);
  }
}

const patch = (label: string): string =>
  JSON.stringify({ summary: label, files: [{ path: 'src/a.ts', content: label }] });

function deps(runner: SandboxRunner, options: Partial<AgentPathDeps> = {}): AgentPathDeps {
  return {
    coder: {
      family: 'family-a',
      tier: 'L',
      model: new ScriptedModel((prompt) =>
        prompt.includes('Decompose this specification') ? '1. implement\n2. test' : patch('candidate'),
      ),
    },
    reviewer: {
      family: 'family-b',
      tier: 'L',
      model: new ScriptedModel(() => JSON.stringify({ accepted: true, findings: [] })),
    },
    policy: new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec'] }),
    workspace: new MemoryWorkspace({ 'src/a.ts': 'export const a = 1;\n' }),
    runner,
    acceptance: new NoAcceptance(),
    config: { image: 'node:20', checks: [{ name: 'check-1', command: ['node', 'check.mjs'] }], maxRevisions: 1 },
    runId: 'retry-fixture',
    actor: 'agent:test',
    spec: 'implement a',
    ...options,
  };
}

async function runCode(path: ReturnType<typeof buildAgentPath>): Promise<string[]> {
  const events: string[] = [];
  const handler = path.handlers.code;
  try {
    const result = await handler.run({
      runId: 'retry-fixture',
      stageKey: 'code',
      params: {},
      span: new Tracer().startTrace('retry').root('code'),
    });
    events.push(`detail:${result.detail}`);
  } catch (error) {
    events.push(`threw:${error instanceof Error ? error.message : String(error)}`);
  }
  for (const entry of path.trace()) {
    events.push(`${entry.event}:${entry.detail}`);
  }
  return events;
}

describe('a transient sandbox failure is classified apart from a deterministic one', () => {
  it('treats a timeout and a host launch failure as transient', () => {
    expect(isTransientFailure({ exitCode: 137, timedOut: true })).toBe(true);
    expect(isTransientFailure({ exitCode: 3221225794, timedOut: false })).toBe(true);
    expect(isTransientFailure({ exitCode: -1, timedOut: false })).toBe(true);
  });

  it('treats a container that ran and exited non-zero as deterministic', () => {
    expect(isTransientFailure({ exitCode: 1, timedOut: false })).toBe(false);
    expect(isTransientFailure({ exitCode: 2, timedOut: false })).toBe(false);
    expect(checkFailureKind({ exitCode: 1, timedOut: false })).toBe('deterministic');
    expect(checkFailureKind({ exitCode: 0, timedOut: true })).toBe('transient');
  });
});

describe('a transient failure replays once, with no model call and the same command', () => {
  it('an initial timeout followed by success passes, with a replay recorded', async () => {
    // The measured shape: the check is killed at the ceiling once, then the identical command passes.
    const runner = new ScriptedRunner([
      { exitCode: 137, timedOut: true },
      { exitCode: 0, stdout: 'check-1 ok' },
    ]);
    const path = buildAgentPath(deps(runner));
    const events = await runCode(path);

    // The check ran twice; both requests name the same command and workspace — the replay is the same
    // measurement, not a new one.
    expect(runner.requests).toHaveLength(2);
    expect(runner.requests[0]?.command).toEqual(runner.requests[1]?.command);
    expect(runner.requests[0]?.workspace).toBe(runner.requests[1]?.workspace);

    // The run passes and says a replay happened, naming the transient cause.
    expect(events.some((event) => event.startsWith('accepted:'))).toBe(true);
    const replay = events.find((event) => event.startsWith('transient-replay:'));
    expect(replay).toBeDefined();
    expect(replay).toContain('timed out');
    expect(replay).toContain('exit 0');
  });

  it('a persistent timeout is a failure that is named as infrastructure, not the candidate', async () => {
    const runner = new ScriptedRunner([{ exitCode: 137, timedOut: true }]);
    const path = buildAgentPath(deps(runner));
    const events = await runCode(path);

    // Exactly two attempts: the run plus one replay, never more.
    expect(runner.requests).toHaveLength(2);
    expect(events.some((event) => event.startsWith('accepted:'))).toBe(false);
    const replay = events.find((event) => event.startsWith('transient-replay:'));
    expect(replay).toContain('timed out again');
  });

  it('carries a concrete diagnostic: which check, that it was replayed, and that it is infrastructure', async () => {
    // Drive `runChecks` through the `test` stage, where the failing detail is surfaced verbatim.
    const runner = new ScriptedRunner([{ exitCode: 137, timedOut: true }]);
    const path = buildAgentPath(deps(runner));
    await runCode(path);
    const failure = await path.handlers.test
      .run({ runId: 'retry-fixture', stageKey: 'test', params: {}, span: new Tracer().startTrace('t').root('test') })
      .then(() => 'no failure')
      .catch((error: Error) => error.message);
    expect(failure).toContain('check-1');
    expect(failure).toContain('twice');
    expect(failure).toContain('infrastructure, not the candidate');
  });

  it('stops on unchanged output: a deterministic failure is never replayed', async () => {
    // A real, non-zero exit: the code failed. A replay would only fail again, so the run must not make
    // one — this is the "unchanged-output stopping" the revision loop already relies on.
    const runner = new ScriptedRunner([{ exitCode: 1, stdout: 'AssertionError: expected 2, got 3' }]);
    const path = buildAgentPath(deps(runner));
    const events = await runCode(path);
    expect(runner.requests).toHaveLength(1);
    expect(events.some((event) => event.startsWith('transient-replay:'))).toBe(false);
  });

  it('the helper itself replays at most the declared limit, and only a transient failure', async () => {
    let calls = 0;
    const transient = (): Promise<{ exitCode: number; timedOut: boolean }> =>
      replayTransientFailures(() => {
        calls += 1;
        return Promise.resolve({ exitCode: 137, stdout: '', stderr: '', timedOut: true, durationMs: 1 });
      });
    await transient();
    expect(calls).toBe(1 + TRANSIENT_REPLAY_LIMIT);

    calls = 0;
    await replayTransientFailures(() => {
      calls += 1;
      return Promise.resolve({ exitCode: 1, stdout: 'boom', stderr: '', timedOut: false, durationMs: 1 });
    });
    expect(calls).toBe(1);
  });
});

describe('a truncated planner reply gets one bounded, materially shorter retry', () => {
  /** A model that is cut off (finish_reason 'length') for its first `truncatedCalls` calls. */
  class TruncatingModel implements PathModel {
    readonly prompts: string[] = [];
    constructor(private readonly truncatedCalls: number) {}
    complete(request: PathCompletionRequest): Promise<PathCompletion> {
      const call = this.prompts.length;
      this.prompts.push(request.prompt);
      const cut = call < this.truncatedCalls;
      return Promise.resolve({
        text: cut ? 'partial reasoning that never reached a plan' : '1. edit src/a.ts\n2. done',
        provider: 'fake',
        model: 'fake-1',
        cached: false,
        finishReason: cut ? 'length' : 'stop',
      });
    }
  }

  function planDeps(model: PathModel): AgentPathDeps {
    return {
      coder: { family: 'family-a', tier: 'L', model },
      reviewer: {
        family: 'family-b',
        tier: 'L',
        model: new ScriptedModel(() => JSON.stringify({ accepted: true, findings: [] })),
      },
      policy: new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec'] }),
      workspace: new MemoryWorkspace({ 'src/a.ts': 'export const a = 1;\n' }),
      runner: new ScriptedRunner([{ exitCode: 0 }]),
      acceptance: new NoAcceptance(),
      config: { image: 'node:20', checks: [{ name: 'check-1', command: ['node', 'check.mjs'] }], maxRevisions: 1 },
      runId: 'plan-fixture',
      actor: 'agent:test',
      spec: 'implement a',
    };
  }

  const planStage = () => ({
    runId: 'plan-fixture',
    stageKey: 'plan',
    params: {},
    span: new Tracer().startTrace('p').root('plan'),
  });

  it('retries once, asks for a shorter plan, and plans from the shorter reply', async () => {
    const model = new TruncatingModel(1);
    const path = buildAgentPath(planDeps(model));
    const planned = await path.handlers.plan.run(planStage());

    expect(model.prompts).toHaveLength(2);
    // The retry is the same task with an explicit instruction to be materially shorter — not a bigger
    // ceiling and not a different question.
    expect(model.prompts[1]).toContain('MATERIALLY SHORTER');
    expect(planned.detail).toBeTruthy();
    expect(path.trace().some((entry) => entry.detail.includes('asked once for a materially shorter plan'))).toBe(true);
  });

  it('a second truncation fails the plan as incomplete, never treated as complete', async () => {
    const model = new TruncatingModel(2);
    const path = buildAgentPath(planDeps(model));
    const failure = await path.handlers.plan
      .run(planStage())
      .then(() => 'planned')
      .catch((error: Error) => error.message);
    expect(model.prompts).toHaveLength(2); // exactly one retry
    expect(failure).toContain('truncated');
    expect(failure).toContain('incomplete, not empty');
    expect(path.trace().some((entry) => entry.event === 'planned')).toBe(false);
  });

  it('the shorter-plan prompt keeps the task and asks for at most five one-line steps', () => {
    const shorter = agentPathShorterPlanPrompt('ORIGINAL PROMPT');
    expect(shorter).toContain('ORIGINAL PROMPT');
    expect(shorter).toContain('at most 5 numbered steps');
    expect(shorter).toContain('MATERIALLY SHORTER');
  });
});
