import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ApprovalGate } from '@buildasaas/approvals';
import type { ApprovalRecord } from '@buildasaas/approvals';
import type { Transport } from '@buildasaas/model-gateway';
import type { AgentPathCheck, ApprovalHandoff } from '@buildasaas/runtime';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';

import { resolveConfiguration } from './configurations.js';
import { writeTaskFixture } from './fixtures.js';
import {
  createGatedAuthorizer,
  createLiveExecutor,
  type AcceptanceScore,
  type LiveBudget,
  type LiveExecutorOptions,
  type LiveRoute,
} from './live-executor.js';
import { loadTasks } from './manifest.js';
import { RUN_STAGES, type ConfigurationId, type ResolvedConfiguration, type Task, type TaskRunRecord } from './types.js';

/**
 * **The capstone (L7): one pass through the system, printed as a timeline of who decided what.**
 *
 * Every other command in this harness measures. This one *shows*: it drives the real agent path —
 * plan → code (with its bounded revision loop) → test → review — over the same executor a live run
 * uses, and prints each decision in the order it was taken, labelled with the thing that took it:
 *
 *   - **policy-made** — a deterministic authorizer decided, with no human in the loop. Its refusals
 *     are shown too, because "the gate allows this" is only meaningful beside "the gate refuses that".
 *   - **approval-gated** — a human decision was *required*, and the timeline carries who decided, in
 *     what role, and why. The capstone supplies a scripted owner, because the alternative to a scripted
 *     human is either a hung process or an invented one.
 *
 * Two rules it will not bend:
 *   - **Deterministic by default.** With no `execution` given, the model is a fake, the sandbox is a
 *     fake, and nothing leaves the machine. A capstone that could only run with a key would be
 *     untestable, and the number of things this repository claims *because it compiled* is zero.
 *   - **A live capstone is the caller's, not the default's.** `mode: 'live'` must be passed explicitly
 *     with real routes; `cli.ts` builds it only behind `LIVE_MODEL=1`, `--confirm-live` and the pass
 *     ceiling, so no code path here can spend money by being called.
 */

/** Who took the decision. `null` means the entry records something nobody decided (a stage, a raise). */
export type CapstoneDecidedBy = 'policy-made' | 'approval-gated';

export interface CapstoneEntry {
  /** Milliseconds since the capstone started, so two scenarios read on one clock. */
  atMs: number;
  kind: 'stage' | 'policy' | 'approval' | 'note';
  label: string;
  /** The decision's result, or what happened for a stage: `allow`, `deny`, `approved`, `ran`, … */
  outcome: string;
  decidedBy: CapstoneDecidedBy | null;
  detail: string;
}

export interface CapstoneScenario {
  name: string;
  configuration: ConfigurationId;
  outcome: TaskRunRecord['outcome'];
  nullReason: string | null;
  acceptancePassed: boolean;
  reviewerIndependent: boolean;
  stageWallClockMs: TaskRunRecord['stageWallClockMs'];
  costUsd: number;
  tokens: number;
}

export interface CapstoneResult {
  /** True only when the caller supplied real routes and a real transport. */
  live: boolean;
  entries: readonly CapstoneEntry[];
  scenarios: readonly CapstoneScenario[];
  /** Every policy decision the runs made, plus the probe's. */
  policyMade: number;
  /** Every decision a human took at an approval gate. */
  approvalGated: number;
  /**
   * USD actually spent. **Zero in deterministic mode**, whatever the fake replies were priced at: a
   * modelled number reported as a spend is exactly the kind of measurement this harness refuses.
   */
  spentUsd: number;
  /** What the replies would cost at their routes' prices. Equal to `spentUsd` when live. */
  modelledUsd: number;
  tokens: number;
}

export interface CapstoneDeterministicExecution {
  mode: 'deterministic';
  /** Defaults to the fake model. Injected so a test can make the coder fail in a chosen way. */
  transport?: Transport;
  /** Defaults to a runner whose result this module chooses; injected only by a test. */
  runner?: SandboxRunner;
}

export interface CapstoneLiveExecution {
  mode: 'live';
  transport: Transport;
  routes: { coder: LiveRoute; reviewer?: LiveRoute };
  image: string;
  checks: readonly AgentPathCheck[];
  acceptanceCommand: readonly string[];
  budget: LiveBudget;
  maxRevisions?: number;
  maxTokens?: number;
  /** The ceiling one acceptance run gets, when the caller wants something other than the default. */
  acceptanceTimeoutMs?: number;
  /**
   * Absent for a real live capstone, which runs its checks in Docker. Present only when a test injects
   * one, so no test of this module needs a Docker daemon.
   */
  runner?: SandboxRunner;
}

export interface CapstoneOptions {
  /** Unused by the fixture corpus, and kept so the signature matches every other entry point. */
  benchmarkRoot: string;
  /** Where the fixture and the runs live. Defaults to a fresh temp directory, removed afterwards. */
  workDir?: string;
  now?: () => number;
  /** The configuration to drive. `C` by default: the full system, which is the point of a capstone. */
  configuration?: ConfigurationId;
  execution?: CapstoneDeterministicExecution | CapstoneLiveExecution;
  /**
   * Two-phase pass accounting for a live capstone. Each of the two scenarios is one live attempt, so its
   * intent is recorded before the scenario can call a model and closed with the spend it measured —
   * or as unknown when the scenario produced no record. A throw from `end` is the caller's refusal and
   * stops the capstone before the next scenario spends.
   */
  attempts?: CapstoneAttemptHooks;
}

/** The two calls a caller makes around one scenario; `null` usage means the scenario threw. */
export interface CapstoneAttemptHooks {
  begin(label: string): void;
  end(label: string, usage: { costUsd: number; unknownUsage?: readonly unknown[] } | null): void;
}

/** The fake model: it answers the three prompts the agent path sends and never reaches a network. */
export function capstoneFakeModel(seen: string[] = []): Transport {
  return (url, init) => {
    seen.push(url);
    const prompt = init.body ?? '';
    const content = prompt.includes('You are the implementation agent')
      ? JSON.stringify({
          summary: 'the capstone coder',
          files: [{ path: 'src/added.ts', content: 'export const added: number = 1;\n' }],
        })
      : prompt.includes('You are the reviewer')
        ? JSON.stringify({ accepted: true, findings: [] })
        : '1. add the file the brief asks for';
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

/**
 * The fake sandbox: the *check* exits with the code this scenario chose, and everything else — the
 * acceptance run — exits zero. Keying off the command rather than off call order is what makes the two
 * scenarios differ in exactly one fact.
 */
class CapstoneRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];

  constructor(private readonly checkExitCode: number) {}

  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    const isCheck = request.command.some((part) => part.endsWith('check.mjs'));
    const exitCode = isCheck ? this.checkExitCode : 0;
    return Promise.resolve({
      exitCode,
      stdout: exitCode === 0 ? 'ok' : '',
      stderr: exitCode === 0 ? '' : 'the check failed',
      timedOut: false,
      durationMs: 1,
    });
  }
}

/**
 * The scripted owner at the gate. It composes the real `@buildasaas/approvals` gate rather than
 * imitating it, so a capstone timeline shows the records the product would actually write: the
 * operations a human approves, the role resolved for the actor, and the latency at the gate.
 */
class ScriptedOwnerGate implements ApprovalHandoff {
  private readonly gate: ApprovalGate;
  readonly records: ApprovalRecord[] = [];

  constructor(
    private readonly options: {
      actor: string;
      role: string;
      outcome: 'approved' | 'denied' | 'edited';
      rationale: string;
      node: () => number;
      started: number;
      onEntry: (entry: CapstoneEntry) => void;
    },
  ) {
    this.gate = new ApprovalGate(() => this.options.node(), {
      resolveRoles: (actor) => (actor === this.options.actor ? [this.options.role] : []),
    });
  }

  async raise(
    input: Parameters<ApprovalHandoff['raise']>[0],
  ): Promise<{ record: { outcome: 'approved' | 'denied' | 'edited' | 'escalated' } }> {
    const raised = this.gate.raise(input);
    const queue = this.gate.pendingRequests();
    const request = queue[queue.length - 1];
    if (request === undefined) {
      throw new Error('capstone: the gate raised nothing to decide');
    }
    this.options.onEntry({
      atMs: this.elapsed(),
      kind: 'approval',
      label: `approval raised: ${request.gateKey}`,
      outcome: 'raised',
      decidedBy: null,
      detail: request.operations.join('; '),
    });
    const decided = this.gate.decide(request.id, {
      actor: this.options.actor,
      outcome: this.options.outcome,
      rationale: this.options.rationale,
    });
    this.records.push(decided);
    this.options.onEntry({
      atMs: this.elapsed(),
      kind: 'approval',
      label: `approval decided by ${this.options.actor} (${this.options.role})`,
      outcome: decided.outcome ?? 'unknown',
      decidedBy: 'approval-gated',
      detail: `${String(decided.rationale)} — ${String(decided.latencyMs)} ms at the gate`,
    });
    const settled = await raised;
    return { record: { outcome: settled.record.outcome ?? 'escalated' } };
  }

  private elapsed(): number {
    return this.options.node() - this.options.started;
  }
}

/** Distinct declared families: a reviewer whose family is the coder's is never an independent review. */
function fixtureRoutes(): { coder: LiveRoute; reviewer: LiveRoute } {
  const route = (model: string, family: string): LiveRoute => ({
    provider: 'openai',
    model,
    family,
    apiKey: 'capstone-key-never-sent',
    baseUrl: 'https://capstone.invalid',
    inputPerMillion: 1,
    outputPerMillion: 2,
  });
  return {
    coder: route('capstone-coder', 'capstone-coder-family'),
    reviewer: route('capstone-reviewer', 'capstone-reviewer-family'),
  };
}

export async function runCapstone(options: CapstoneOptions): Promise<CapstoneResult> {
  const now = options.now ?? ((): number => Date.now());
  const started = now();
  const work = options.workDir ?? mkdtempSync(join(tmpdir(), 'buildasaas-capstone-'));
  const removesWork = options.workDir === undefined;
  const entries: CapstoneEntry[] = [];
  const execution = options.execution ?? { mode: 'deterministic' as const };

  try {
    const fixtureRoot = join(work, 'corpus');
    writeTaskFixture(fixtureRoot, { id: 'capstone-demo', set: 'primary' });
    const task = loadTasks(fixtureRoot)[0];
    if (task === undefined) {
      throw new Error('capstone: the fixture corpus loaded no task');
    }

    const configuration = resolveConfiguration({
      id: options.configuration ?? 'C',
      environment: 'sandbox',
      sets: ['primary'],
    });

    const scenarios: CapstoneScenario[] = [];
    const observed: string[] = [];
    const base: ScenarioCommon = {
      execution,
      task,
      work,
      configuration,
      now,
      started,
      entries,
      observed,
      ...(options.attempts === undefined ? {} : { attempts: options.attempts }),
    };

    const scenarioOne = await runScenario({
      ...base,
      name: 'the path converges, and the gate allows every action it takes',
      checkExitCode: 0,
      expectsApproval: false,
    });
    scenarios.push(scenarioOne);

    const scenarioTwo = await runScenario({
      ...base,
      name: 'the revision bound is exhausted, and the decision goes to a human',
      checkExitCode: 2,
      expectsApproval: true,
    });
    scenarios.push(scenarioTwo);

    // The refusal branch, on the same allowlist the run used rather than one written for the occasion:
    // an action the agent path never performs, asked about so the `deny` is *shown* and not assumed.
    const refusal = createGatedAuthorizer().authorize({ actor: 'actor:nobody', action: 'deploy', resource: 'production' });
    entries.push({
      atMs: now() - started,
      kind: 'policy',
      label: 'probe: deploy production (an action the agent path never performs)',
      outcome: refusal.result,
      decidedBy: 'policy-made',
      detail: refusal.reason,
    });

    const sorted = [...entries].sort((a, b) => a.atMs - b.atMs);
    const modelledUsd = scenarios.reduce((total, scenario) => total + scenario.costUsd, 0);
    const tokens = scenarios.reduce((total, scenario) => total + scenario.tokens, 0);
    const live = execution.mode === 'live';
    return {
      live,
      entries: sorted,
      scenarios,
      policyMade: sorted.filter((entry) => entry.decidedBy === 'policy-made').length,
      approvalGated: sorted.filter((entry) => entry.decidedBy === 'approval-gated').length,
      spentUsd: live ? modelledUsd : 0,
      modelledUsd,
      tokens,
    };
  } finally {
    if (removesWork) {
      rmSync(work, { recursive: true, force: true });
    }
  }
}

interface ScenarioCommon {
  execution: CapstoneDeterministicExecution | CapstoneLiveExecution;
  task: Task;
  work: string;
  configuration: ResolvedConfiguration;
  now: () => number;
  started: number;
  entries: CapstoneEntry[];
  observed: string[];
  attempts?: CapstoneAttemptHooks;
}

async function runScenario(
  input: ScenarioCommon & { name: string; checkExitCode: number; expectsApproval: boolean },
): Promise<CapstoneScenario> {
  const { configuration, execution, now, started, entries, observed, task, work } = input;
  const scenarioStarted = now() - started;
  const suffix = input.expectsApproval ? 'exhausted' : 'converged';

  const routes =
    execution.mode === 'live'
      ? execution.routes
      : fixtureRoutes();
  const transport = execution.mode === 'live' ? execution.transport : (execution.transport ?? capstoneFakeModel(observed));
  // Absent only for a real live capstone, which runs its checks in Docker — the one configuration this
  // module cannot fake, and which no test of it needs.
  const runner = execution.runner ?? (execution.mode === 'live' ? undefined : new CapstoneRunner(input.checkExitCode));
  const image = execution.mode === 'live' ? execution.image : 'capstone:no-image';
  const checks: readonly AgentPathCheck[] =
    execution.mode === 'live' ? execution.checks : [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }];
  const acceptanceCommand = execution.mode === 'live' ? execution.acceptanceCommand : ['node', '/opt/acceptance/run.mjs'];
  const budget: LiveBudget = execution.mode === 'live' ? execution.budget : { maxTokens: 100_000, capUsd: 1 };

  const gate = new ScriptedOwnerGate({
    actor: 'owner@example.test',
    role: 'owner',
    // The scripted owner refuses the abandonment. `approved` would end the run as a human-accepted
    // candidate, which is a different story; the capstone shows the refusal.
    outcome: 'denied',
    rationale: 'the candidate did not converge; a human will not accept it on this evidence',
    node: now,
    started,
    onEntry: (entry) => entries.push(entry),
  });

  const executorOptions: LiveExecutorOptions = {
    root: join(work, suffix),
    image,
    checks: [...checks],
    // One revision, so the exhaustion scenario reaches its handoff on the first loop rather than the
    // third: the timeline is the point, and three identical rounds of it are noise.
    maxRevisions: input.expectsApproval ? 1 : (execution.mode === 'live' ? (execution.maxRevisions ?? 2) : 2),
    ...(execution.mode === 'live' && execution.maxTokens !== undefined ? { maxTokens: execution.maxTokens } : {}),
    coder: routes.coder,
    ...(routes.reviewer === undefined ? {} : { reviewer: routes.reviewer }),
    budget,
    acceptanceCommand: [...acceptanceCommand],
    ...(execution.mode === 'live' && execution.acceptanceTimeoutMs !== undefined
      ? { acceptanceTimeoutMs: execution.acceptanceTimeoutMs }
      : {}),
    transport,
    ...(runner === undefined ? {} : { runner }),
    approvals: gate,
    observePolicyDecision: (observation) => {
      entries.push({
        atMs: now() - started,
        kind: 'policy',
        label: `${observation.action} ${observation.resource}`,
        outcome: observation.result,
        decidedBy: 'policy-made',
        detail: observation.reason,
      });
    },
    now,
  };

  const live = createLiveExecutor(executorOptions);
  // One scenario is one live attempt: its intent is durable before the path can call a model, and it is
  // closed with what the scenario measured — or as unknown when the scenario threw or `score` did.
  const attemptLabel = `capstone scenario '${suffix}'`;
  input.attempts?.begin(attemptLabel);
  let record: TaskRunRecord;
  let score: AcceptanceScore;
  try {
    record = await live.executor({
      task,
      configuration,
      repeat: 0,
      seed: 'capstone',
      split: 'dev',
    });
    score = await live.score({ task, record });
  } catch (error) {
    input.attempts?.end(attemptLabel, null);
    throw error;
  }
  // A refusal here (a scenario whose usage could not be measured) stops the capstone before the second
  // scenario spends, and the ledger already holds the unknown marker.
  input.attempts?.end(attemptLabel, record.efficiency);

  // The stage bars come from the record's own per-stage numbers, laid end to end: the record is the
  // fact, and a second stopwatch in this module would be a second, disagreeing fact.
  let cursor = 0;
  for (const stage of RUN_STAGES) {
    const ms = record.stageWallClockMs[stage];
    if (ms === null) {
      continue;
    }
    entries.push({
      atMs: scenarioStarted + cursor,
      kind: 'stage',
      label: `stage ${stage} ran`,
      outcome: 'ran',
      decidedBy: null,
      detail: `${String(ms)} ms`,
    });
    cursor += ms;
  }

  entries.push({
    atMs: now() - started,
    kind: 'note',
    label: `scenario '${suffix}' ended`,
    outcome: record.outcome,
    decidedBy: null,
    detail: record.nullReason ?? `acceptance ${score.passed ? 'passed' : 'failed'}`,
  });

  const tokens = record.efficiency.tokensIn + record.efficiency.tokensOut;
  return {
    name: input.name,
    configuration: record.configuration,
    outcome: record.outcome,
    nullReason: record.nullReason,
    acceptancePassed: score.passed && !score.skipped,
    reviewerIndependent: record.reviewerIndependent,
    stageWallClockMs: record.stageWallClockMs,
    costUsd: record.efficiency.costUsd,
    tokens,
  };
}

/** The timeline, then the tallies. A reader should be able to tell who decided what without the code. */
export function renderCapstone(result: CapstoneResult): string[] {
  const lines: string[] = [];
  lines.push(
    result.live
      ? 'capstone: the real agent path against real models, and who decided what'
      : 'capstone: the real agent path against a deterministic fake model, and who decided what',
  );
  lines.push(
    result.live
      ? 'mode: LIVE — real models were called within the stated caps; the spend below is measured'
      : 'mode: deterministic — no model was called, no request left this machine, nothing was spent',
  );
  lines.push('');
  lines.push('scenarios:');
  for (const scenario of result.scenarios) {
    lines.push(`  ${scenario.name}`);
    lines.push(
      `    configuration ${scenario.configuration}; outcome ${scenario.outcome}; ` +
        `acceptance ${scenario.acceptancePassed ? 'passed' : 'not passed'}${result.live ? '' : ' (a scripted suite, not a real one)'}; ` +
        `reviewer independent ${String(scenario.reviewerIndependent)}; ` +
        `${String(scenario.tokens)} token(s); ${result.live ? '' : 'modelled '}$${scenario.costUsd.toFixed(6)}`,
    );
    if (scenario.nullReason !== null) {
      lines.push(`    stopped: ${scenario.nullReason}`);
    }
  }
  lines.push('');
  lines.push('timeline (ms since the capstone started):');
  for (const entry of result.entries) {
    const who = entry.decidedBy === null ? '-'.padEnd(15) : entry.decidedBy.padEnd(15);
    lines.push(
      `  ${String(entry.atMs).padStart(7)} ms  ${entry.kind.padEnd(9)} ${who} ${entry.label} → ${entry.outcome}`,
    );
    lines.push(`                              ${entry.detail}`);
  }
  lines.push('');
  lines.push(
    `decisions: ${String(result.policyMade)} policy-made (a deterministic authorizer decided, no human), ` +
      `${String(result.approvalGated)} approval-gated (a human had to decide).`,
  );
  lines.push(
    result.live
      ? `spend: $${result.spentUsd.toFixed(6)} across ${String(result.scenarios.length)} scenario(s), ${String(result.tokens)} token(s)`
      : `spend: $0 — a deterministic capstone calls no model (${String(result.tokens)} modelled token(s), ` +
          `which would have cost $${result.modelledUsd.toFixed(6)} at the routes' prices)`,
  );
  return lines;
}
