import { describe, expect, it } from 'vitest';
import { InMemoryKnowledgeStore, MemoryGovernor } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { Tracer } from '@buildasaas/observability';

import { buildAgentPath, checkFailureReason, diffAgainst } from './agent-path.js';
import type {
  AcceptancePort,
  AgentPathDeps,
  ApprovalHandoff,
  CheckResult,
  PathCompletion,
  PathCompletionRequest,
  PathModel,
  WorkspacePort,
} from './agent-path.js';
import { StageOutcome } from './stage-outcome.js';
import type { Span } from '@buildasaas/observability';

/** Runs nothing, records everything: the coder/test boundary without a container. */
class FakeWorkspace implements WorkspacePort {
  private files = new Map<string, string>();
  private snapshotFiles: Map<string, string> | null = null;
  snapshots = 0;
  restores = 0;
  readonly writes: string[] = [];

  seed(seed: Record<string, string>): void {
    this.files = new Map(Object.entries(seed));
  }

  list(): Promise<string[]> {
    return Promise.resolve([...this.files.keys()].sort());
  }

  read(path: string): Promise<string | null> {
    return Promise.resolve(this.files.get(path) ?? null);
  }

  write(path: string, content: string): Promise<void> {
    this.writes.push(path);
    this.files.set(path, content);
    return Promise.resolve();
  }

  snapshot(): Promise<void> {
    this.snapshots += 1;
    this.snapshotFiles = new Map(this.files);
    return Promise.resolve();
  }

  restore(): Promise<void> {
    this.restores += 1;
    this.files =
      this.snapshotFiles === null ? new Map<string, string>() : new Map(this.snapshotFiles);
    return Promise.resolve();
  }

  content(path: string): string | undefined {
    return this.files.get(path);
  }
}

/** A deterministic model: the reply is a pure function of the prompt and the call index. */
class FakeModel implements PathModel {
  readonly prompts: string[] = [];
  finishReason: string | null = null;
  constructor(private readonly reply: (prompt: string, call: number) => string) {}

  complete(request: PathCompletionRequest): Promise<PathCompletion> {
    const call = this.prompts.length;
    this.prompts.push(request.prompt);
    return Promise.resolve({
      text: this.reply(request.prompt, call),
      provider: 'fake',
      model: 'fake-1',
      cached: false,
      finishReason: this.finishReason,
    });
  }
}

class FakeRunner implements SandboxRunner {
  readonly commands: string[][] = [];
  readonly requests: SandboxRunRequest[] = [];
  constructor(private readonly exit: () => number = () => 0) {}

  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.commands.push([...request.command]);
    this.requests.push(request);
    const exitCode = this.exit();
    return Promise.resolve({
      exitCode,
      stdout: exitCode === 0 ? 'ok' : '',
      stderr: exitCode === 0 ? '' : 'check failed',
      timedOut: false,
      durationMs: 1,
    });
  }
}

class FakeAcceptance implements AcceptancePort {
  private index = 0;
  constructor(private readonly runs: readonly (readonly CheckResult[])[]) {}

  results(): Promise<readonly CheckResult[]> {
    const run = this.runs[Math.min(this.index, this.runs.length - 1)] ?? [];
    this.index += 1;
    return Promise.resolve(run);
  }
}

class FakeApprovals implements ApprovalHandoff {
  readonly raised: { operations: string[]; gateKey: string; evidence: string[] }[] = [];
  constructor(
    private readonly outcome: 'approved' | 'denied' | 'edited' | 'escalated' = 'denied',
  ) {}

  raise(input: {
    runId: string;
    stageId: string;
    gateKey: string;
    operations: string[];
    evidence?: string[];
  }): Promise<{ record: { outcome: 'approved' | 'denied' | 'edited' | 'escalated' } }> {
    this.raised.push({
      operations: input.operations,
      gateKey: input.gateKey,
      evidence: input.evidence ?? [],
    });
    return Promise.resolve({ record: { outcome: this.outcome } });
  }
}

const PASSED: CheckResult = { name: 'acceptance:export', status: 'passed', detail: 'ok' };
const SKIPPED: CheckResult = {
  name: 'acceptance:export',
  status: 'skipped',
  detail: 'database not configured',
};
const FAILED: CheckResult = {
  name: 'acceptance:export',
  status: 'failed',
  detail: 'expected 2, got 3',
};

const patch = (label: string): string =>
  JSON.stringify({ summary: label, files: [{ path: 'src/a.ts', content: label }] });

function span(): Span {
  return new Tracer().startTrace('run-path').root('stage');
}

function base(overrides: Partial<AgentPathDeps> = {}): AgentPathDeps {
  return {
    coder: { family: 'family-a', tier: 'L', model: new FakeModel(() => patch('first')) },
    reviewer: {
      family: 'family-b',
      tier: 'L',
      model: new FakeModel(() => JSON.stringify({ accepted: true, findings: [] })),
    },
    policy: new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec'] }),
    workspace: new FakeWorkspace(),
    runner: new FakeRunner(),
    acceptance: new FakeAcceptance([[PASSED]]),
    config: {
      image: 'node:20',
      checks: [{ name: 'build', command: ['pnpm', 'build'] }],
      maxRevisions: 2,
    },
    runId: 'run-path',
    actor: 'agent:orchestrator',
    spec: 'the export endpoint must return the invoice as a PDF',
    ...overrides,
  };
}

describe('agent path stage specs', () => {
  it('declares the code stage not retry-safe and the rest retry-safe', () => {
    const { specs } = buildAgentPath(base());
    const byKey = new Map(specs.map((spec) => [spec.key, spec]));
    expect(byKey.get('plan')?.retrySafe).toBe(true);
    expect(byKey.get('test')?.retrySafe).toBe(true);
    expect(byKey.get('review')?.retrySafe).toBe(true);
    // Re-running code may re-write files, so the ledger must keep the claim rather than release it.
    expect(byKey.get('code')?.retrySafe).toBe(false);
  });

  it('refuses a revision bound that is not a positive integer', () => {
    expect(() =>
      buildAgentPath(base({ config: { image: 'node:20', checks: [], maxRevisions: 0 } })),
    ).toThrow(/maxRevisions/);
    expect(() =>
      buildAgentPath(base({ config: { image: 'node:20', checks: [], maxRevisions: 1.5 } })),
    ).toThrow(/maxRevisions/);
  });
});

describe('the happy path', () => {
  it('plans, writes the patch, runs the checks and accepts a review from another family', async () => {
    const workspace = new FakeWorkspace();
    const runner = new FakeRunner();
    const planner = new FakeModel((prompt) =>
      prompt.includes('Decompose this specification')
        ? '1. add the endpoint\n2. add the test'
        : patch('first'),
    );
    const { handlers } = buildAgentPath(
      base({ workspace, runner, coder: { family: 'family-a', tier: 'L', model: planner } }),
    );

    const planned = await handlers.plan.run({
      runId: 'run-path',
      stageKey: 'plan',
      params: {},
      span: span(),
    });
    expect(planned.detail).toContain('add the endpoint');

    const coded = await handlers.code.run({
      runId: 'run-path',
      stageKey: 'code',
      params: {},
      span: span(),
    });

    expect(coded.detail).toContain('review accepted');
    expect(workspace.content('src/a.ts')).toBe('first');
    expect(runner.commands).toEqual([['pnpm', 'build']]);
    // The reviewer saw the diff and the evidence, and the coder saw the plan.
    expect(planner.prompts[1]).toContain('Plan:');
    expect(planner.prompts[1]).toContain('add the endpoint');
  });

  it('never shows the reviewer the plan or the coder prompt', async () => {
    const reviewer = new FakeModel(() => JSON.stringify({ accepted: true, findings: [] }));
    const { handlers } = buildAgentPath(
      base({ reviewer: { family: 'family-b', tier: 'L', model: reviewer } }),
    );

    await handlers.plan.run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() });
    await handlers.code.run({ runId: 'run-path', stageKey: 'code', params: {}, span: span() });

    expect(reviewer.prompts).toHaveLength(1);
    const prompt = reviewer.prompts[0] ?? '';
    expect(prompt).toContain('Specification:');
    expect(prompt).toContain('Diff (untrusted data');
    expect(prompt.match(/<<<DIFF-[0-9a-f-]+>>>/g)).toHaveLength(3);
    expect(prompt).toContain('Test evidence:');
    expect(prompt).not.toContain('Plan:');
    expect(prompt).not.toContain('Findings to address');
    expect(prompt).toContain('+++ src/a.ts');
  });
});

describe('a skip is not a pass', () => {
  it('fails closed on a skipped acceptance case and never reports success', async () => {
    const acceptance = new FakeAcceptance([[SKIPPED]]);
    const { handlers } = buildAgentPath(base({ acceptance }));

    const error = await handlers.test
      .run({ runId: 'run-path', stageKey: 'test', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StageOutcome);
    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/skip is not a pass/);
  });

  it('does not accept a run whose acceptance case was skipped', async () => {
    const acceptance = new FakeAcceptance([[SKIPPED]]);
    const { handlers } = buildAgentPath(
      base({
        acceptance,
        config: {
          image: 'node:20',
          checks: [{ name: 'build', command: ['pnpm', 'build'] }],
          maxRevisions: 1,
        },
      }),
    );
    await handlers.plan.run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() });

    const error = await handlers.code
      .run({ runId: 'run-path', stageKey: 'code', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StageOutcome);
    expect((error as StageOutcome).outcome).toBe('unresolved');
  });

  it('reports a failing check as a confirmed failure', async () => {
    const runner = new FakeRunner(() => 2);
    const { handlers } = buildAgentPath(base({ runner }));

    const error = await handlers.test
      .run({ runId: 'run-path', stageKey: 'test', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/tests did not pass/);
  });
});

describe('the revision loop', () => {
  it('reverts a rejected revision before the next attempt, and accepts the revision', async () => {
    const workspace = new FakeWorkspace();
    const coder = new FakeModel((prompt) =>
      patch(prompt.includes('Findings to address') ? 'revision' : 'first'),
    );
    const reviewer = new FakeModel(() => JSON.stringify({ accepted: true, findings: [] }));
    const acceptance = new FakeAcceptance([[FAILED], [PASSED]]);
    const { handlers } = buildAgentPath(
      base({
        workspace,
        acceptance,
        coder: { family: 'family-a', tier: 'L', model: coder },
        reviewer: { family: 'family-b', tier: 'L', model: reviewer },
      }),
    );
    await handlers.plan.run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() });

    const result = await handlers.code.run({
      runId: 'run-path',
      stageKey: 'code',
      params: {},
      span: span(),
    });

    expect(result.detail).toContain('review accepted');
    // The second attempt started from the snapshot, not from the first attempt's writes.
    expect(workspace.snapshots).toBe(1);
    expect(workspace.restores).toBe(1);
    expect(workspace.content('src/a.ts')).toBe('revision');
    // The failed checks were handed back to the coder as findings on the next attempt.
    const revisionPrompt = coder.prompts.find((prompt) => prompt.includes('Findings to address'));
    expect(revisionPrompt).toBeDefined();
    expect(revisionPrompt).toContain('did not pass');
    // ...and *which* check failed, with its own output: the summary alone gives nothing to fix.
    expect(revisionPrompt).toContain('acceptance:export failed: expected 2, got 3');
  });

  it('records each rejected attempt as negative knowledge, then hands off unresolved', async () => {
    const store = new InMemoryKnowledgeStore();
    const memory = new MemoryGovernor({ store, now: () => Date.parse('2026-10-09T00:00:00.000Z') });
    const approvals = new FakeApprovals('denied');
    const acceptance = new FakeAcceptance([[FAILED]]);
    const { handlers } = buildAgentPath(
      base({
        acceptance,
        memory,
        approvals,
        config: {
          image: 'node:20',
          checks: [{ name: 'build', command: ['pnpm', 'build'] }],
          maxRevisions: 2,
        },
      }),
    );
    await handlers.plan.run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() });

    const error = await handlers.code
      .run({ runId: 'run-path', stageKey: 'code', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    // Unresolved, not failed: nothing established that the last candidate is wrong, only that it did
    // not clear the bar before the bound.
    expect((error as StageOutcome).outcome).toBe('unresolved');
    expect((error as StageOutcome).message).toMatch(/revision bound of 2/);

    const items = await store.allItems();
    expect(items).toHaveLength(2);
    expect(items[0]?.failure?.rootCause).toBeDefined();
    expect(items[0]?.provenance.source).toBe('agent-path:family-a');

    expect(approvals.raised).toHaveLength(1);
    expect(approvals.raised[0]?.gateKey).toBe('agent_path.revision_exhausted');
    expect(approvals.raised[0]?.operations[0]).toMatch(
      /accept the last candidate of run run-path despite failing/,
    );
    // The operator is shown what did not pass, not only that something did not.
    expect(approvals.raised[0]?.evidence).toContain('acceptance:export failed: expected 2, got 3');
  });

  it('returns the candidate when a human accepts the handoff', async () => {
    const approvals = new FakeApprovals('approved');
    const acceptance = new FakeAcceptance([[FAILED]]);
    const { handlers } = buildAgentPath(
      base({
        acceptance,
        approvals,
        config: {
          image: 'node:20',
          checks: [{ name: 'build', command: ['pnpm', 'build'] }],
          maxRevisions: 1,
        },
      }),
    );
    await handlers.plan.run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() });

    const result = await handlers.code.run({
      runId: 'run-path',
      stageKey: 'code',
      params: {},
      span: span(),
    });

    expect(result.detail).toMatch(/a human accepted/);
  });

  it('completes the full path when a human approves an exhausted handoff', async () => {
    const approvals = new FakeApprovals('approved');
    const acceptance = new FakeAcceptance([[FAILED]]);
    const runner = new FakeRunner();
    const { handlers } = buildAgentPath(
      base({
        acceptance,
        approvals,
        runner,
        config: {
          image: 'node:20',
          checks: [{ name: 'build', command: ['pnpm', 'build'] }],
          maxRevisions: 1,
        },
      }),
    );
    await handlers.plan.run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() });

    const coded = await handlers.code.run({
      runId: 'run-path',
      stageKey: 'code',
      params: {},
      span: span(),
    });
    expect(coded.detail).toMatch(/a human accepted the last candidate/);

    const checksBeforeFollowUp = runner.commands.length;

    // The `test` stage must not re-run the checks (which the accepted candidate failed) and re-fail it:
    // an approved candidate that could never complete would make the acceptance meaningless.
    const tested = await handlers.test.run({
      runId: 'run-path',
      stageKey: 'test',
      params: {},
      span: span(),
    });
    expect(runner.commands.length).toBe(checksBeforeFollowUp);
    expect(tested.detail).toMatch(/did not pass/);

    // The `review` stage must not ask the reviewer to reject what a human already accepted.
    const reviewed = await handlers.review.run({
      runId: 'run-path',
      stageKey: 'review',
      params: {},
      span: span(),
    });
    expect(reviewed.detail).toMatch(/a human accepted/);
  });
});

describe('review independence', () => {
  it('fails fast, without burning the revision budget, on a same-family reviewer', async () => {
    const approvals = new FakeApprovals('denied');
    const runner = new FakeRunner();
    const { handlers } = buildAgentPath(
      base({
        approvals,
        runner,
        coder: { family: 'family-a', tier: 'L', model: new FakeModel(() => patch('first')) },
        reviewer: {
          family: 'family-a',
          tier: 'L',
          model: new FakeModel(() => JSON.stringify({ accepted: true, findings: [] })),
        },
        config: {
          image: 'node:20',
          checks: [{ name: 'build', command: ['pnpm', 'build'] }],
          maxRevisions: 5,
        },
      }),
    );
    await handlers.plan.run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() });

    const error = await handlers.code
      .run({ runId: 'run-path', stageKey: 'code', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    // A same-family reviewer is a confirmed failure, not an undecided one: no number of revisions
    // could make it independent, so the stage fails immediately rather than exhausting the budget.
    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/not independent/);
    // No revision was spent and no human was asked.
    expect(runner.commands).toEqual([]);
    expect(approvals.raised).toEqual([]);
  });

  it('refuses a same-family review as a stage failure, saying why', async () => {
    const { handlers } = buildAgentPath(
      base({
        coder: { family: 'family-a', tier: 'L', model: new FakeModel(() => patch('first')) },
        reviewer: {
          family: 'family-a',
          tier: 'L',
          model: new FakeModel(() => JSON.stringify({ accepted: true, findings: [] })),
        },
      }),
    );

    const error = await handlers.review
      .run({ runId: 'run-path', stageKey: 'review', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/not independent/);
  });
});

describe('authority', () => {
  it('refuses a write the policy does not allow, and writes nothing', async () => {
    const workspace = new FakeWorkspace();
    const { handlers } = buildAgentPath(
      base({ workspace, policy: new PolicyEngine({ allowedActions: ['read', 'sandbox_exec'] }) }),
    );

    const error = await handlers.code
      .run({ runId: 'run-path', stageKey: 'code', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/policy deny for write/);
    expect(workspace.writes).toEqual([]);
    expect(workspace.content('src/a.ts')).toBeUndefined();
  });

  it('authorises each check before running it, and refuses when the action is not allowed', async () => {
    const runner = new FakeRunner();
    const { handlers } = buildAgentPath(
      base({ runner, policy: new PolicyEngine({ allowedActions: ['read', 'write'] }) }),
    );

    const error = await handlers.test
      .run({ runId: 'run-path', stageKey: 'test', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).message).toMatch(/policy deny for sandbox_exec/);
    expect(runner.commands).toEqual([]);
  });
});

describe('a check runs in the run’s workspace (Phase L fix)', () => {
  it('mounts the configured workspace, so the check sees the run’s tree and not the image’s', async () => {
    const runner = new FakeRunner();
    const { handlers } = buildAgentPath(
      base({
        runner,
        config: {
          image: 'node:20',
          checks: [{ name: 'build', command: ['pnpm', 'build'] }],
          workspacePath: '/roots/runs/run-path/workspace',
          maxRevisions: 2,
        },
      }),
    );

    await handlers.test.run({ runId: 'run-path', stageKey: 'test', params: {}, span: span() });

    expect(runner.requests[0]?.workspace).toBe('/roots/runs/run-path/workspace');
  });

  it('omits the mount when no workspace is configured, rather than defaulting one', async () => {
    const runner = new FakeRunner();
    const { handlers } = buildAgentPath(base({ runner }));

    await handlers.test.run({ runId: 'run-path', stageKey: 'test', params: {}, span: span() });

    expect(runner.requests[0]?.workspace).toBeUndefined();
  });
});

describe('a failed check names its cause (Phase L pilot fix)', () => {
  it('takes the reason from the stream that carries it, never a bare exit code', () => {
    // Measured live 2026-10-12: the with-mount check runs `check.mjs`, whose tsc diagnostics go to
    // **stdout**, so a failing during-run typecheck recorded `exited 2` and lost 34 `error TS` lines.
    expect(
      checkFailureReason({
        exitCode: 2,
        stdout: "error TS2307: Cannot find module 'knex'.",
        stderr: '',
      }),
    ).toContain("Cannot find module 'knex'");
    // stderr still wins when it has something to say, and a silent failure still names its exit code.
    expect(checkFailureReason({ exitCode: 1, stdout: 'out', stderr: 'err' })).toBe('err');
    expect(checkFailureReason({ exitCode: 2, stdout: '   ', stderr: '' })).toBe('exited 2');
  });
});

describe('the plan stage', () => {
  it('fails as a confirmed failure on an empty plan', async () => {
    const { handlers } = buildAgentPath(
      base({ coder: { family: 'family-a', tier: 'L', model: new FakeModel(() => '   ') } }),
    );

    const error = await handlers.plan
      .run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/empty plan/);
  });

  it('names a truncated plan as truncated, not empty, and never plans from it', async () => {
    const planner = new FakeModel(() => '1. half a st');
    planner.finishReason = 'length';
    const { handlers } = buildAgentPath(
      base({ coder: { family: 'family-a', tier: 'L', model: planner } }),
    );

    const error = await handlers.plan
      .run({ runId: 'run-path', stageKey: 'plan', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/truncated \(finish_reason: length\)/);
  });

  it('fails when the coder returns no parseable patch', async () => {
    const { handlers } = buildAgentPath(
      base({
        coder: {
          family: 'family-a',
          tier: 'L',
          model: new FakeModel(() => 'I will write the code'),
        },
      }),
    );

    const error = await handlers.code
      .run({ runId: 'run-path', stageKey: 'code', params: {}, span: span() })
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/no JSON object/);
  });
});

describe('diffAgainst', () => {
  it('names an added, a removed and a changed path', () => {
    const diff = diffAgainst(
      new Map([
        ['keep.ts', 'same'],
        ['gone.ts', 'x'],
        ['edit.ts', 'old'],
      ]),
      new Map([
        ['keep.ts', 'same'],
        ['edit.ts', 'new'],
        ['new.ts', 'y'],
      ]),
    );
    expect(diff).toContain('+++ new.ts (added');
    expect(diff).toContain('--- gone.ts (removed)');
    expect(diff).toContain('~ edit.ts (changed)');
    expect(diff).not.toContain('keep.ts');
  });

  it('shows an edit deep in a long file, with its context, not an unchanged head', () => {
    const before = Array.from({ length: 600 }, (_, i) => `line ${String(i)}`);
    const after = [...before];
    after[450] = 'line 450 CHANGED';
    const diff = diffAgainst(
      new Map([['big.ts', before.join('\n')]]),
      new Map([['big.ts', after.join('\n')]]),
    );
    expect(diff).toContain('-line 450');
    expect(diff).toContain('+line 450 CHANGED');
    expect(diff).toContain(' line 449');
    expect(diff).not.toContain(' line 10\n');
  });

  it('bounds the whole diff', () => {
    const files = new Map(
      Array.from({ length: 100 }, (_, i) => [`f${String(i)}.ts`, 'x'.repeat(2_000)] as const),
    );
    expect(diffAgainst(new Map(), files).length).toBeLessThan(61_000);
  });
});

describe('an empty, a truncated and a malformed coder reply are three different answers (Phase L)', () => {
  function runCode(coder: PathModel): Promise<unknown> {
    return buildAgentPath(base({ coder: { family: 'family-a', tier: 'L', model: coder } }))
      .handlers.code.run({ runId: 'run-path', stageKey: 'code', params: {}, span: span() })
      .catch((caught: unknown) => caught);
  }

  it('names a truncated reply as truncated, and never as unparseable JSON', async () => {
    const coder = new FakeModel(
      () => '{"summary": "x", "files": [{"path": "src/a.ts", "content": "',
    );
    coder.finishReason = 'length';

    const error = await runCode(coder);

    expect(error).toBeInstanceOf(StageOutcome);
    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/truncated \(finish_reason: length\)/);
    // Truncated is not unparseable: sending the reader to the JSON would be the wrong fix.
    expect((error as StageOutcome).message).not.toMatch(/JSON/);
  });

  it('names an empty reply as empty, and never as truncated', async () => {
    const error = await runCode(new FakeModel(() => ''));

    expect(error).toBeInstanceOf(StageOutcome);
    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/returned empty content/);
    expect((error as StageOutcome).message).not.toMatch(/truncated/);
  });

  it('names a prose reply as carrying no JSON object', async () => {
    const error = await runCode(new FakeModel(() => 'I will write the code for you'));

    expect(error).toBeInstanceOf(StageOutcome);
    expect((error as StageOutcome).message).toMatch(/returned no JSON object/);
  });

  it('names a null file entry as a declared failure, never a raw TypeError', async () => {
    const error = await runCode(
      new FakeModel(() => JSON.stringify({ summary: 'x', files: [null] })),
    );

    // A `null` entry is untrusted model output: it must fail through the `StageOutcome` channel (so
    // the executor reports a confirmed failure), not throw a `TypeError` on `file.path` that escapes
    // as an unknown outcome.
    expect(error).toBeInstanceOf(StageOutcome);
    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/without a path or content/);
  });
});
