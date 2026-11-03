import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresRunStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import { DefaultModelGateway, OpenAiAdapter, ProviderCostCaps, routeKey } from '@buildasaas/model-gateway';
import type { ProviderId, Transport } from '@buildasaas/model-gateway';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { AGENT_PATH_STAGE_SPECS, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { ApprovalHandoff, PathModel, RunRequest, StageHandler } from '@buildasaas/runtime';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAgentPathHandlers, runWorkspaceSegment } from './agent-path.js';
import type { AgentPathWorkerConfig } from './agent-path.js';
import { integrationGate } from './integration.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const PROVIDER: ProviderId = 'openai';
const MODEL = 'fixture-model';
const ROUTE = routeKey(PROVIDER, MODEL);

/**
 * The failure matrix, executed against real PostgreSQL with the real executor, the real agent-path
 * wiring and the **real** model gateway (`DefaultModelGateway` + `OpenAiAdapter`): only the provider
 * transport is faked, so every failure travels the gateway's own retry, budget and usage-accounting
 * code before the executor classifies the stage. No network request is made and no provider is called.
 *
 * What each row asserts is the *system's* claim: a stage that did not succeed is not recorded as
 * succeeded, a claim whose effect is unknown is retained rather than released, and no completion or
 * spend is invented.
 */
const gate = integrationGate(['DATABASE_URL']);

/**
 * The policy every scenario runs under; the stage's own authorization is bound by its handler. `egress`
 * is included because the agent path's `code`/`test` stages declare it: a scenario that omitted it would
 * have the boundary deny the stage before the failure the row is about.
 */
const allowed = new PolicyEngine({
  allowedActions: ['read', 'write', 'sandbox_exec', 'model_call', 'egress'],
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function completion(text: string, tokensIn = 10, tokensOut = 5): Response {
  return jsonResponse(200, {
    choices: [{ message: { content: text }, finish_reason: 'stop' }],
    // Every adapter call must report usage now; a response without it is rejected as unknown usage.
    usage: { prompt_tokens: tokensIn, completion_tokens: tokensOut },
  });
}

/** The prompt the adapter actually sent: the message contents joined, as the acceptors read it. */
function promptOf(body: unknown): string {
  const parsed = (typeof body === 'string' ? JSON.parse(body) : body) as {
    messages?: { content?: string }[];
  };
  return (parsed.messages ?? []).map((message) => message.content ?? '').join('\n');
}

interface FakeProvider {
  /** Provider attempts the adapter actually made. */
  calls: number;
  readonly prompts: string[];
  readonly transport: Transport;
}

/** A provider that is never reached: records each attempt and answers with the supplied behaviour. */
function provider(
  answer: (prompt: string, call: number) => Response | Promise<Response> | Error,
): FakeProvider {
  const state = { calls: 0, prompts: [] as string[] };
  const transport: Transport = (_url, init) => {
    state.calls += 1;
    const prompt = promptOf(init.body);
    state.prompts.push(prompt);
    const answered = answer(prompt, state.calls);
    if (answered instanceof Error) {
      return Promise.reject(answered);
    }
    return Promise.resolve(answered);
  };
  return {
    get calls() {
      return state.calls;
    },
    prompts: state.prompts,
    transport,
  };
}

function gateway(
  fake: FakeProvider,
  options: { caps?: ProviderCostCaps; maxAttempts?: number } = {},
): DefaultModelGateway {
  return new DefaultModelGateway({
    providers: { [PROVIDER]: new OpenAiAdapter({ apiKey: 'fixture', transport: fake.transport }) },
    routes: { L: [{ provider: PROVIDER, model: MODEL }] },
    // Small, so a reservation is a number this test can reason about rather than a page of digits.
    defaultMaxTokens: 64,
    // A synthetic rate, not a provider's: it only has to make an upper bound and a cap comparable.
    pricing: [{ provider: PROVIDER, model: MODEL, inputPerMillion: 1000, outputPerMillion: 1000 }],
    retry: { maxAttempts: options.maxAttempts ?? 3, baseDelayMs: 0 },
    ...(options.caps === undefined ? {} : { providerCaps: options.caps }),
  });
}

class FakeRunner implements SandboxRunner {
  /** Requests the runner was asked to run, and of those, the commands that actually started. */
  readonly requests: SandboxRunRequest[] = [];
  readonly commands: string[][] = [];
  constructor(private readonly behaviour: (request: SandboxRunRequest) => SandboxRunResult | Error = () => pass()) {}

  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    const result = this.behaviour(request);
    if (result instanceof Error) {
      // A startup failure: the command never began, so it is not counted as one that ran.
      return Promise.reject(result);
    }
    this.commands.push([...request.command]);
    return Promise.resolve(result);
  }
}

function pass(): SandboxRunResult {
  return { exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 };
}

class FakeApprovals implements ApprovalHandoff {
  readonly raised: { gateKey: string; operations: string[] }[] = [];
  constructor(private readonly outcome: 'approved' | 'denied' = 'denied') {}

  raise(input: { gateKey: string; operations: string[] }): Promise<{
    record: { outcome: 'approved' | 'denied' | 'edited' | 'escalated' };
  }> {
    this.raised.push({ gateKey: input.gateKey, operations: input.operations });
    return Promise.resolve({ record: { outcome: this.outcome } });
  }
}

const PLAN = '1. add the export endpoint\n2. run the checks';
const PATCH = JSON.stringify({
  summary: 'add the export endpoint',
  files: [{ path: 'src/export.ts', content: 'export const exportInvoice = (): string => "pdf";\n' }],
});

/** Answers each agent-path role with a valid reply, so a stage only fails where the test makes it. */
function happyPath(overrides: (prompt: string) => Response | undefined = () => undefined) {
  return (prompt: string): Response => {
    const replaced = overrides(prompt);
    if (replaced !== undefined) {
      return replaced;
    }
    if (prompt.includes('Decompose this specification')) {
      return completion(PLAN);
    }
    if (prompt.includes('You are the implementation agent')) {
      return completion(PATCH);
    }
    if (prompt.includes('You are the reviewer')) {
      return completion(JSON.stringify({ accepted: true, findings: [] }));
    }
    return jsonResponse(404, { error: { message: 'unexpected prompt in this fixture' } });
  };
}

describe.skipIf(!gate.enabled)('failure matrix <-> postgres', () => {
  let pool!: ReturnType<typeof createPool>;
  let log!: PostgresEventLog;
  let effects!: PostgresEffectLedger;
  let runs!: PostgresRunStore;
  const roots: string[] = [];

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    log = new PostgresEventLog(pool);
    effects = new PostgresEffectLedger(pool);
    runs = new PostgresRunStore(pool);
  });

  afterAll(async () => {
    await pool.end();
    for (const dir of roots) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function root(): string {
    const dir = mkdtempSync(join(tmpdir(), 'buildasaas-failure-matrix-'));
    roots.push(dir);
    return dir;
  }

  function config(base: string, overrides: Partial<AgentPathWorkerConfig> = {}): AgentPathWorkerConfig {
    return {
      root: base,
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

  function handlersFor(
    base: string,
    models: { coder: PathModel; reviewer: PathModel },
    options: {
      runner?: SandboxRunner;
      approvals?: ApprovalHandoff;
      maxRevisions?: number;
    } = {},
  ): Record<string, StageHandler> {
    return createAgentPathHandlers(
      config(base, options.maxRevisions === undefined ? {} : { maxRevisions: options.maxRevisions }),
      {
        coder: { family: 'family-a', tier: 'L', model: models.coder },
        reviewer: { family: 'family-b', tier: 'L', model: models.reviewer },
        policy: allowed,
        runner: options.runner ?? new FakeRunner(),
        // The generated product's acceptance leg, kept apart from the build checks as in the worker.
        acceptance: () => ({
          results: () =>
            Promise.resolve([{ name: 'acceptance:fixture', status: 'passed' as const, detail: 'ok' }]),
        }),
        ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
      },
    );
  }

  function executor(handlers: Record<string, StageHandler>): RunExecutor {
    return new RunExecutor({
      tracer: new Tracer(),
      policy: allowed,
      eventLog: log,
      effects,
      runs,
      handlers,
      resolveProvenance: NO_PROVENANCE,
    });
  }

  function request(runId: string, stages: readonly string[], spec = 'add a PDF export endpoint'): RunRequest {
    return {
      runId,
      actor: 'failure-matrix',
      kind: 'build',
      stages: AGENT_PATH_STAGE_SPECS.filter((stage) => stages.includes(stage.key)).map((stage) => ({
        ...stage,
        params: { spec },
      })),
    };
  }

  async function intent(runId: string): Promise<void> {
    await runs.request({ runId, kind: 'build', actor: 'failure-matrix' });
  }

  async function typesOf(runId: string): Promise<string[]> {
    return (await log.readByRun(runId, 1000)).map((event) => event.type);
  }

  /** The stages the timeline records as succeeded — a plan that succeeded before a later failure. */
  async function succeededKeys(runId: string): Promise<string[]> {
    return (await log.readByRun(runId, 1000))
      .filter((event) => event.type === 'stage.succeeded')
      .map((event) => (event.payload as { key?: string }).key ?? '');
  }

  async function finishedStatus(runId: string): Promise<string | undefined> {
    const finished = (await log.readByRun(runId, 1000)).filter((event) => event.type === 'run.finished');
    return (finished.at(-1)?.payload as { status?: string } | undefined)?.status;
  }

  async function claim(runId: string, stageKey: string): Promise<{ applied_at: Date | null } | undefined> {
    const rows = await pool.query<{ applied_at: Date | null }>(
      'SELECT applied_at FROM stage_effect WHERE run_id = $1 AND stage_key = $2',
      [runId, stageKey],
    );
    return rows.rows[0];
  }

  /**
   * Row 1 — the provider answers 5xx on every attempt. The gateway retries a 5xx (three attempts by
   * policy) and then reports that every provider failed. The stage must not be recorded as succeeded,
   * and because the registered handler does not attest retry-safety, the claim stays claimed for
   * investigation rather than being released for a retry that cannot be shown to be harmless.
   */
  it('records no success and keeps the claim when every provider attempt answers 5xx', async () => {
    const base = root();
    const fake = provider(() => jsonResponse(503, { error: { message: 'upstream unavailable' } }));
    const model = gateway(fake);
    const runId = `run-fm-5xx-${Date.now()}`;
    await intent(runId);

    const result = await executor(handlersFor(base, { coder: model, reviewer: model })).execute(
      request(runId, ['plan']),
    );

    // Three attempts: the gateway's own bounded retry, not a retry the executor invented.
    expect(fake.calls).toBe(3);
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]).toMatchObject({ key: 'plan', status: 'unresolved' });
    expect(result.stages[0]?.detail).toMatch(/upstream unavailable/);
    expect(await runs.statusOf(runId)).toBe('unresolved');
    expect(await finishedStatus(runId)).toBe('unresolved');
    expect(await typesOf(runId)).toContain('stage.unresolved');
    expect(await typesOf(runId)).not.toContain('stage.succeeded');
    // Retained, not released: the claim records that this stage's effect is unresolved.
    expect(await claim(runId, 'plan')).toMatchObject({ applied_at: null });
  }, 30_000);

  /**
   * Row 1 — the provider drops the connection. `TypeError('fetch failed')` is the gateway's own
   * dropped-connection classification and is retried like a 5xx; the outcome is the same refusal.
   */
  it('records no success when the provider drops the connection on every attempt', async () => {
    const base = root();
    const fake = provider(() => new TypeError('fetch failed'));
    const model = gateway(fake);
    const runId = `run-fm-drop-${Date.now()}`;
    await intent(runId);

    const result = await executor(handlersFor(base, { coder: model, reviewer: model })).execute(
      request(runId, ['plan']),
    );

    expect(fake.calls).toBe(3);
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toMatch(/fetch failed/);
    expect(await runs.statusOf(runId)).toBe('unresolved');
    expect(await typesOf(runId)).not.toContain('stage.succeeded');
    expect(await claim(runId, 'plan')).toMatchObject({ applied_at: null });
  }, 30_000);

  /**
   * Row 2 — the provider does not answer. A timeout is a **failed step**, not a flake: the gateway
   * makes exactly one attempt, and the stage is unresolved rather than successful. Waiting out the
   * window is simulated by rejecting with the same `TimeoutError` the transport produces.
   */
  it('classifies a provider timeout as a single non-retried failure, not a success', async () => {
    const base = root();
    const fake = provider(
      () => new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    );
    const model = gateway(fake);
    const runId = `run-fm-timeout-${Date.now()}`;
    await intent(runId);

    const result = await executor(handlersFor(base, { coder: model, reviewer: model })).execute(
      request(runId, ['plan']),
    );

    expect(fake.calls).toBe(1);
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toMatch(/aborted due to timeout/);
    expect(await runs.statusOf(runId)).toBe('unresolved');
    expect(await typesOf(runId)).not.toContain('stage.succeeded');
    expect(await claim(runId, 'plan')).toMatchObject({ applied_at: null });
  }, 30_000);

  /**
   * Row 3 — a candidate the model returned is malformed (a file entry with no content). The reply is
   * rejected before anything is written, so the well-formed file beside the malformed entry must not
   * reach the workspace: a half-applied candidate is a change the model never proposed.
   */
  it('writes nothing at all from a malformed candidate', async () => {
    const base = root();
    const fake = provider(
      happyPath((prompt) =>
        prompt.includes('You are the implementation agent')
          ? completion(
              JSON.stringify({
                summary: 'partial',
                files: [
                  { path: 'src/good.ts', content: 'export const good = 1;\n' },
                  { path: 'src/bad.ts' },
                ],
              }),
            )
          : undefined,
      ),
    );
    const model = gateway(fake);
    const runId = `run-fm-malformed-${Date.now()}`;
    const workspace = join(base, 'runs', runWorkspaceSegment(runId), 'workspace');
    mkdirSync(join(workspace, 'src'), { recursive: true });
    writeFileSync(join(workspace, 'src', 'app.ts'), 'export const app = 0;\n', 'utf8');
    await intent(runId);

    const result = await executor(
      handlersFor(base, { coder: model, reviewer: model }, { maxRevisions: 1 }),
    ).execute(request(runId, ['plan', 'code']));

    expect(result.status).toBe('failed');
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'failed']);
    expect(result.stages[1]?.detail).toMatch(/file without a path or content/);
    // Nothing of the candidate landed, including the entry that was well formed.
    expect(existsSync(join(workspace, 'src', 'good.ts'))).toBe(false);
    expect(existsSync(join(workspace, 'src', 'bad.ts'))).toBe(false);
    expect(existsSync(join(workspace, 'src', 'app.ts'))).toBe(true);
    expect(await runs.statusOf(runId)).toBe('failed');
    // The plan succeeded; the malformed candidate never became a succeeded code stage.
    expect(await succeededKeys(runId)).toEqual(['plan']);
  }, 30_000);

  /** Row 3 — a reviewer verdict with no `accepted` field is malformed, and cannot be a pass. */
  it('does not accept a reviewer reply that carries no verdict', async () => {
    const base = root();
    const fake = provider(
      happyPath((prompt) =>
        prompt.includes('You are the reviewer') ? completion(JSON.stringify({ findings: [] })) : undefined,
      ),
    );
    const model = gateway(fake);
    const runId = `run-fm-no-verdict-${Date.now()}`;
    await intent(runId);

    const result = await executor(
      handlersFor(base, { coder: model, reviewer: model }, { maxRevisions: 1 }),
    ).execute(request(runId, ['plan', 'code']));

    expect(result.status).toBe('failed');
    expect(result.stages[1]?.detail).toMatch(/reviewer returned no verdict/);
    expect(await runs.statusOf(runId)).toBe('failed');
    expect(await finishedStatus(runId)).toBe('failed');
  }, 30_000);

  /**
   * Row 4 — the route's configured USD cap is already spent. The gateway refuses the reservation
   * before the adapter is invoked, the run records no success, and the spend the ledger reports never
   * exceeds the configured cap.
   */
  it('refuses a call over the exhausted route cap without calling the provider or overspending', async () => {
    const base = root();
    const fake = provider(() => completion(PLAN));
    const caps = new ProviderCostCaps({ [ROUTE]: 0.02 });
    const model = gateway(fake, { caps });
    // Spend the route's headroom in one direct call: 15 tokens at $1000/M = $0.015, leaving $0.005.
    await model.complete({ tier: 'L', prompt: 'warm the route', maxTokens: 8 });
    const spentBefore = caps.spentUsd(ROUTE);
    const callsBefore = fake.calls;
    const runId = `run-fm-cap-${Date.now()}`;
    await intent(runId);

    const result = await executor(handlersFor(base, { coder: model, reviewer: model })).execute(
      request(runId, ['plan']),
    );

    // Refused before the provider: the run made no attempt of its own.
    expect(fake.calls).toBe(callsBefore);
    expect(caps.spentUsd(ROUTE)).toBe(spentBefore);
    expect(caps.spentUsd(ROUTE)).toBeLessThanOrEqual(0.02);
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toMatch(/cost cap exceeded/);
    expect(await runs.statusOf(runId)).toBe('unresolved');
    expect(await typesOf(runId)).not.toContain('stage.succeeded');
  }, 30_000);

  /**
   * Row 4 — the coder's route cannot cover another reply. The agent path stops before making the
   * call, so the stage ends as a declared failure with the cap as the recorded reason and one fewer
   * provider call than a success would have made.
   */
  it('stops the code stage when the route cap cannot cover another reply', async () => {
    const base = root();
    const capsTable: Partial<Record<string, number>> = { [ROUTE]: 1 };
    const caps = new ProviderCostCaps(capsTable);
    const fake = provider((prompt) => {
      if (prompt.includes('Decompose this specification')) {
        // Once the plan is answered, the route's headroom is cut to almost nothing.
        capsTable[ROUTE] = 0.000_001;
        return completion(PLAN);
      }
      return completion(PATCH);
    });
    const model = gateway(fake, { caps });
    const runId = `run-fm-budget-stop-${Date.now()}`;
    await intent(runId);

    const result = await executor(handlersFor(base, { coder: model, reviewer: model })).execute(
      request(runId, ['plan', 'code']),
    );

    expect(fake.calls).toBe(1); // the plan only: the code call was never made
    expect(result.status).toBe('failed');
    expect(result.stages[1]?.detail).toMatch(/cost cap cannot cover another reply/);
    expect(caps.spentUsd(ROUTE)).toBeCloseTo(0.015, 9);
    expect(await runs.statusOf(runId)).toBe('failed');
    expect(await succeededKeys(runId)).toEqual(['plan']);
  }, 30_000);

  /**
   * Row 7 — the sandbox never starts. A runner that throws before running the command (an
   * unreachable daemon, an image that cannot be fetched) leaves the stage unresolved and its claim
   * retained: nothing reports a passed check, and the effect is not released for a blind retry.
   */
  it('does not pass a stage whose sandbox could not start, and keeps its claim', async () => {
    const base = root();
    const fake = provider(happyPath());
    const model = gateway(fake);
    const runner = new FakeRunner(
      () => new Error('sandbox could not start: cannot connect to the Docker daemon'),
    );
    const runId = `run-fm-sandbox-${Date.now()}`;
    await intent(runId);

    const result = await executor(
      handlersFor(base, { coder: model, reviewer: model }, { runner, maxRevisions: 1 }),
    ).execute(request(runId, ['plan', 'code']));

    expect(runner.commands).toHaveLength(0); // the command never started
    expect(runner.requests).toHaveLength(1);
    expect(result.status).toBe('unresolved');
    expect(result.stages[1]?.status).toBe('unresolved');
    expect(result.stages[1]?.detail).toMatch(/cannot connect to the Docker daemon/);
    expect(result.stages[1]?.detail).not.toMatch(/check\(s\) passed/);
    expect(await runs.statusOf(runId)).toBe('unresolved');
    expect(await succeededKeys(runId)).toEqual(['plan']);
    expect(await claim(runId, 'code')).toMatchObject({ applied_at: null });
  }, 30_000);

  /**
   * Row 8 — the revision bound is exhausted. Every attempt's checks fail, the loop hands the run to
   * an operator, and the outcome is unresolved, never success: nobody has decided the candidate is
   * acceptable, so calling it failed would assert a verdict the system does not have.
   */
  it('reports revision-bound exhaustion as unresolved after raising the handoff', async () => {
    const base = root();
    const fake = provider(happyPath());
    const model = gateway(fake);
    const runner = new FakeRunner(() => ({
      exitCode: 1,
      stdout: 'error TS2322: type mismatch',
      stderr: '',
      timedOut: false,
      durationMs: 1,
    }));
    const approvals = new FakeApprovals('approved');
    const runId = `run-fm-revisions-${Date.now()}`;
    await intent(runId);

    const result = await executor(
      handlersFor(base, { coder: model, reviewer: model }, { runner, approvals, maxRevisions: 2 }),
    ).execute(request(runId, ['plan', 'code']));

    expect(runner.commands).toHaveLength(2); // one per revision, not more
    expect(result.status).toBe('unresolved');
    expect(result.stages[1]?.status).toBe('unresolved');
    expect(result.stages[1]?.detail).toMatch(/revision bound of 2 exhausted/);
    expect(approvals.raised).toHaveLength(1);
    expect(approvals.raised[0]?.gateKey).toBe('agent_path.revision_exhausted');
    expect(approvals.raised[0]?.operations.join(' ')).toMatch(/exhausted 2 revisions/);
    expect(await runs.statusOf(runId)).toBe('unresolved');
    expect(await finishedStatus(runId)).toBe('unresolved');
    expect(await succeededKeys(runId)).toEqual(['plan']);
    expect(await claim(runId, 'code')).toMatchObject({ applied_at: null });
  }, 30_000);
});
