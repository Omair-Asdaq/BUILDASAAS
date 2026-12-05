import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type {
  Alert,
  Approval,
  CreateRunBody,
  DecisionBody,
  DeployBody,
  Deployment,
  Event,
  GovernancePatterns,
  KillSwitch,
  KnowledgeItemView,
  ProjectSummary,
  Run,
  SetKillSwitchBody,
  Settings,
  SystemHealth,
} from '@buildasaas/contracts';

import { App } from './App';
import { ApiError } from './api/client';
import type { ControlPlaneClient } from './api/client';

const TOKEN = 'good-token';

function run(runId: string, status: Run['status'], productId: string | null = null): Run {
  return {
    runId,
    kind: 'build',
    actor: 'operator',
    productId,
    status,
    attempt: null,
    reason: status === 'unresolved' ? 'effect outcome unknown' : null,
    requestedAt: '2026-10-16T10:00:00.000Z',
    startedAt: null,
    finishedAt: null,
  };
}

function approval(id: string, overrides: Partial<Approval> = {}): Approval {
  return {
    id,
    runId: 'run-a',
    stageId: 'approve:deploy',
    gateKey: 'deploy',
    operations: ['docker compose up -d app@sha256:abc'],
    requiredRoles: [],
    raisedAt: Date.parse('2026-10-16T10:00:00Z'),
    decidedAt: null,
    outcome: null,
    actor: null,
    role: null,
    rationale: null,
    latencyMs: null,
    ...overrides,
  };
}

function knowledgeItem(id: string, overrides: Partial<KnowledgeItemView> = {}): KnowledgeItemView {
  return {
    id,
    layer: 'project',
    status: 'active',
    statement: `what the run learned, ${id}`,
    topic: 'testing',
    scope: 'project',
    confidence: 0.8,
    projectId: null,
    tags: [],
    createdAt: '2026-10-16T10:00:00.000Z',
    lastVerifiedAt: null,
    supersededBy: null,
    deprecated: false,
    stale: false,
    evidenceCount: 1,
    provenanceSource: 'agent-path:family-a',
    hasFailure: false,
    ...overrides,
  };
}

const SETTINGS: Settings = {
  operator: { name: 'operator', roles: ['deployer'] },
  models: {
    provider: 'openai-compatible',
    name: 'deepseek/deepseek-v4.1-flash',
    baseUrlHost: 'api.commandcode.ai',
    priceInPerMillion: 0.03,
    priceOutPerMillion: 0.12,
    priceCachedInPerMillion: null,
    costCapUsd: 1,
  },
  review: {
    provider: 'openai-compatible',
    name: 'z-ai/glm-5.3-flash',
    baseUrlHost: 'api.commandcode.ai',
    family: 'glm',
  },
  families: { coder: 'deepseek', reviewer: 'glm' },
  policy: { allowedActions: ['read', 'write', 'sandbox_exec'] },
  sandbox: { docker: true, image: 'node:22-alpine', egressHosts: ['registry.npmjs.org'] },
  paths: { agentWorkspaceRoot: 'C:/ws', phaseArtifactRoot: null },
};

/** The nav destinations the mockups draw, in order, as the sidebar must present them. */
const NAV_LABELS = [
  'Home',
  'New Build',
  'Projects',
  'Approvals',
  'Knowledge',
  'System Health',
  'Settings',
];

/** The UI's port, backed by arrays; every call it receives is recorded for assertions. */
class FakeClient implements ControlPlaneClient {
  runs: Run[] = [];
  approvals: Approval[] = [];
  switches: KillSwitch[] = [];
  alertList: Alert[] = [];
  knowledgeItems: KnowledgeItemView[] = [];
  settingsView: Settings = SETTINGS;
  /** When set, the run list answers 401 the way a revoked token does. */
  refuse = false;
  decisions: { id: string; body: DecisionBody }[] = [];
  switchCalls: SetKillSwitchBody[] = [];
  created: CreateRunBody[] = [];
  events: Event[] = [];
  gateHistory: GovernancePatterns = { decisionsRead: 0, patterns: [] };
  /** Deployment records by product id: what the Deployment card and Projects row read. */
  byProduct = new Map<string, Deployment[]>();
  /** Deployment records by run id, for the run-scoped route. */
  runDeployments = new Map<string, Deployment[]>();
  /** When set, the deployment routes answer 404, the way an API with no deployment wiring does. */
  deploymentsUnwired = false;
  /** Every deploy request the console made, so a test can assert the body it sent. */
  deployRequests: { runId: string; body: DeployBody }[] = [];

  constructor(private readonly token: string) {}

  private guard(): void {
    if (this.token !== TOKEN) {
      throw new ApiError(401, 'unauthorized');
    }
  }

  health(): Promise<boolean> {
    return Promise.resolve(true);
  }
  listRuns(filter: { status?: Run['status'] } = {}): Promise<Run[]> {
    this.guard();
    if (this.refuse) {
      return Promise.reject(new ApiError(401, 'unauthorized'));
    }
    return Promise.resolve(
      this.runs.filter((r) => filter.status === undefined || r.status === filter.status),
    );
  }
  getRun(runId: string): Promise<Run> {
    const found = this.runs.find((r) => r.runId === runId);
    return found === undefined
      ? Promise.reject(new ApiError(404, 'run not found'))
      : Promise.resolve(found);
  }
  runEvents(): Promise<Event[]> {
    return Promise.resolve(this.events);
  }
  runApprovals(runId: string): Promise<Approval[]> {
    return Promise.resolve(this.approvals.filter((a) => a.runId === runId));
  }
  createRun(body: CreateRunBody): Promise<string> {
    this.created.push(body);
    return Promise.resolve('run-new');
  }
  pendingApprovals(): Promise<Approval[]> {
    return Promise.resolve(this.approvals.filter((a) => a.decidedAt === null));
  }
  decide(id: string, body: DecisionBody): Promise<Approval> {
    this.decisions.push({ id, body });
    const index = this.approvals.findIndex((a) => a.id === id);
    const decided: Approval = {
      ...this.approvals[index]!,
      decidedAt: Date.now(),
      // The API stores an `edit-plan` decision as the pre-existing `edited` outcome; the fake says the
      // same, so a console test sees the record the server would actually return.
      outcome: body.outcome === 'edit-plan' ? 'edited' : body.outcome,
      actor: 'operator',
      rationale: body.rationale,
    };
    this.approvals[index] = decided;
    return Promise.resolve(decided);
  }
  governancePatterns(): Promise<GovernancePatterns> {
    return Promise.resolve(this.gateHistory);
  }
  killSwitches(): Promise<KillSwitch[]> {
    return Promise.resolve(this.switches);
  }
  setKillSwitch(body: SetKillSwitchBody): Promise<KillSwitch> {
    this.switchCalls.push(body);
    const record: KillSwitch = {
      id: `ks-${this.switchCalls.length}`,
      ...body,
      at: new Date().toISOString(),
    };
    this.switches = [record];
    return Promise.resolve(record);
  }
  alerts(): Promise<Alert[]> {
    return Promise.resolve(this.alertList);
  }
  ackAlert(): Promise<void> {
    return Promise.resolve();
  }

  /**
   * Projects, derived the way the API derives them: one row per `productId` over the runs it holds.
   * There is no project record in this fake either, because there is none in the system.
   */
  projects(): Promise<ProjectSummary[]> {
    this.guard();
    const groups = new Map<string | null, Run[]>();
    for (const record of this.runs) {
      groups.set(record.productId, [...(groups.get(record.productId) ?? []), record]);
    }
    return Promise.resolve(
      [...groups].map(([productId, group]) => {
        const newest = group[0]!;
        return {
          productId,
          runs: group.length,
          activeRuns: group.filter((r) => r.status === 'pending' || r.status === 'running').length,
          latestStatus: newest.status,
          latestRunId: newest.runId,
          lastActivityAt: newest.startedAt ?? newest.requestedAt,
          costUsd: null,
        };
      }),
    );
  }

  /** The shared layers, plus one project's own when named: the API's `scopedItems`. */
  knowledge(projectId?: string): Promise<KnowledgeItemView[]> {
    this.guard();
    return Promise.resolve(
      this.knowledgeItems.filter(
        (item) => projectId === undefined || item.projectId === null || item.projectId === projectId,
      ),
    );
  }

  /** The measured aggregate: the database answers, no queue is configured, the switches are real. */
  systemHealth(): Promise<SystemHealth> {
    this.guard();
    const global = this.switches.find((s) => s.scope === 'global' && s.enabled) ?? null;
    return Promise.resolve({
      ok: global === null,
      checkedAt: '2026-10-16T10:00:00.000Z',
      database: { ok: true, detail: null },
      queue: null,
      killSwitches: { engaged: this.switches.filter((s) => s.enabled).length, global },
      alerts: { unacked: this.alertList.filter((a) => a.ackedBy === null).length },
      console: { built: true },
      subsystems: ['agent path'],
    });
  }

  settings(): Promise<Settings> {
    this.guard();
    return Promise.resolve(this.settingsView);
  }

  streamUrl(): string {
    return '/api/stream';
  }

  deployments(runId: string): Promise<Deployment[]> {
    this.guard();
    if (this.deploymentsUnwired) {
      return Promise.reject(new ApiError(404, 'deployment is not configured for this API'));
    }
    return Promise.resolve(this.runDeployments.get(runId) ?? []);
  }

  projectDeployments(productId: string): Promise<Deployment[]> {
    this.guard();
    if (this.deploymentsUnwired) {
      return Promise.reject(new ApiError(404, 'deployment is not configured for this API'));
    }
    return Promise.resolve(this.byProduct.get(productId) ?? []);
  }

  deployment(id: string): Promise<Deployment> {
    this.guard();
    for (const records of this.runDeployments.values()) {
      const found = records.find((record) => record.deploymentId === id);
      if (found !== undefined) {
        return Promise.resolve(found);
      }
    }
    return Promise.reject(new ApiError(404, 'deployment not found'));
  }

  deploy(runId: string, body: DeployBody): Promise<{ runId: string; sourceRunId: string; productId: string }> {
    this.guard();
    this.deployRequests.push({ runId, body });
    return Promise.resolve({ runId: 'run-deploy', sourceRunId: runId, productId: 'slugify-live' });
  }
}

function mount(fake: FakeClient, options: { path?: string; signedIn?: boolean } = {}): void {
  render(
    <App
      makeClient={(token) => (token === TOKEN ? fake : new FakeClient(token))}
      initialToken={options.signedIn === false ? null : TOKEN}
      initialPath={options.path ?? '/'}
    />,
  );
}

afterEach(() => {
  cleanup();
});

describe('control UI', () => {
  it('refuses a wrong token at sign-in and lets the right one in', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { signedIn: false });
    const input = screen.getByLabelText('API token');

    fireEvent.change(input, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That token was refused.');

    fireEvent.change(input, { target: { value: TOKEN } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Welcome to BUILDASAAS' })).toBeTruthy();
  });

  it('signs the operator out when the API refuses the token mid-session', async () => {
    const fake = new FakeClient(TOKEN);
    fake.refuse = true;
    mount(fake);
    // Instead of a wall of 401s on every card, the session ends and sign-in is offered again.
    expect(await screen.findByLabelText('API token')).toBeTruthy();
  });

  it('draws the seven sidebar destinations the mockups name', async () => {
    mount(new FakeClient(TOKEN));
    const nav = await screen.findByRole('navigation', { name: 'main' });
    const labels = within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent?.replace(/^[^\p{L}]+/u, ''));
    expect(labels).toEqual(NAV_LABELS);
  });

  it('shows every run state as its own chip, with no merged "done"', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = (['pending', 'running', 'succeeded', 'failed', 'unresolved'] as const).map(
      (status) => run(`run-${status}`, status),
    );
    mount(fake, { path: '/runs' });
    const table = await screen.findByRole('table');
    for (const status of ['pending', 'running', 'succeeded', 'failed', 'unresolved']) {
      const chip = within(table).getByText(status, { selector: '.chip' });
      expect(chip.className).toBe(`chip ${status}`);
    }
    expect(within(table).queryByText('done')).toBeNull();
  });

  it('keeps a failed stage a failure in the execution stepper rather than calling the phase done', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-pipe', 'failed')];
    const stage = (seq: number, type: string, key: string) => ({
      seq,
      actor: 'agent-path:run-pipe',
      type,
      payload: { runId: 'run-pipe', key },
      at: '2026-10-16T10:00:00.000Z',
    });
    fake.events = [
      stage(1, 'stage.succeeded', 'plan'),
      stage(2, 'stage.succeeded', 'code'),
      stage(3, 'stage.failed', 'test'),
    ];
    mount(fake, { path: '/runs/run-pipe' });

    const pipeline = await screen.findByRole('region', { name: 'execution pipeline' });
    expect(pipeline.textContent).toContain('2 of 3 phases complete');
    // Research and Deployment carry no stage in this run: they are absent, not pending.
    expect(within(pipeline).getByText('Research').parentElement?.textContent).toContain('\u2014');
    expect(within(pipeline).getByText('Deployment').parentElement?.textContent).toContain('\u2014');
    expect(within(pipeline).getByText('Testing').parentElement?.textContent).toContain('Failed');
  });

  it('summarises a run from the figures it recorded, and leaves unrecorded ones as an em dash', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [
      {
        ...run('run-sum', 'succeeded'),
        startedAt: '2026-10-16T10:00:00.000Z',
        finishedAt: '2026-10-16T10:02:14.000Z',
      },
    ];
    fake.events = [
      {
        seq: 1,
        actor: 'agent-path:run-sum',
        type: 'model.usage',
        payload: {
          runId: 'run-sum',
          stage: 'code',
          role: 'coder',
          tokensIn: 1000,
          cachedTokensIn: 0,
          tokensOut: 200,
          costUsd: 0.004,
        },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    mount(fake, { path: '/runs/run-sum' });

    const summary = await screen.findByRole('region', { name: 'run summary' });
    expect(summary.textContent).toContain('2m 14s');
    expect(summary.textContent).toContain('$0.0040');
    // No event named a file and no test stage ran, so neither is reported as zero.
    expect(summary.textContent).toContain('Files named\u2014');
    expect(summary.textContent).toContain('Checks\u2014');
    // There is no pause endpoint, so the card says where the real control lives.
    expect(summary.textContent).toContain('Use the kill switch on System Health');
  });

  it('will not send a denial without a reason, and sends an approval as approved', async () => {
    const fake = new FakeClient(TOKEN);
    fake.approvals = [approval('ap-1'), approval('ap-2')];
    mount(fake, { path: '/approvals' });

    const cards = await screen.findAllByRole('article');
    const first = cards[0]!;
    const deny = within(first).getByRole('button', { name: 'Deny' });
    expect((deny as HTMLButtonElement).disabled).toBe(true);
    expect(within(first).getByText('docker compose up -d app@sha256:abc')).toBeTruthy();

    fireEvent.change(within(first).getByLabelText(/Rationale/), {
      target: { value: 'wrong image' },
    });
    expect((deny as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(deny);
    await waitFor(() => expect(fake.decisions).toHaveLength(1));
    expect(fake.decisions[0]).toEqual({
      id: 'ap-1',
      body: { outcome: 'denied', rationale: 'wrong image' },
    });

    fireEvent.click(within(cards[1]!).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(fake.decisions).toHaveLength(2));
    expect(fake.decisions[1]?.body.outcome).toBe('approved');
  });

  it('hides Revise and Edit on a non-clarification gate, and offers them on the clarification gate', async () => {
    const fake = new FakeClient(TOKEN);
    // The same console, two gates: a stopped candidate has no plan to re-plan, a clarification does.
    fake.approvals = [
      approval('ap-stopped', { gateKey: 'agent_path.stopped', stageId: 'code' }),
      approval('ap-clarify', { gateKey: 'agent_path.clarification', stageId: 'plan' }),
    ];
    mount(fake, { path: '/approvals' });

    const cards = await screen.findAllByRole('article');
    const stopped = cards.find((card) => card.getAttribute('aria-label')?.includes('agent_path.stopped'))!;
    const clarify = cards.find((card) => card.getAttribute('aria-label')?.includes('clarification'))!;

    // HIDDEN, not disabled: re-planning a stopped candidate is an operation that does not exist.
    expect(within(stopped).queryByRole('button', { name: 'Revise plan' })).toBeNull();
    expect(within(stopped).queryByRole('button', { name: 'Edit plan' })).toBeNull();
    // Always available, whatever the gate.
    expect(within(stopped).getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(within(stopped).getByRole('button', { name: 'Deny' })).toBeTruthy();

    expect(within(clarify).getByRole('button', { name: 'Revise plan' })).toBeTruthy();
    expect(within(clarify).getByRole('button', { name: 'Edit plan' })).toBeTruthy();
  });

  it('requires feedback to revise and plan text to edit, and sends what was typed', async () => {
    const fake = new FakeClient(TOKEN);
    fake.approvals = [approval('ap-c', { gateKey: 'agent_path.clarification', stageId: 'plan' })];
    mount(fake, { path: '/approvals' });

    const card = (await screen.findAllByRole('article'))[0]!;
    const revise = within(card).getByRole('button', { name: 'Revise plan' }) as HTMLButtonElement;
    const edit = within(card).getByRole('button', { name: 'Edit plan' }) as HTMLButtonElement;

    // Neither is offerable with an empty rationale: the API refuses both without one.
    expect(revise.disabled).toBe(true);
    expect(edit.disabled).toBe(true);

    fireEvent.change(within(card).getByLabelText(/Rationale/), { target: { value: 'the plan is wrong' } });
    // Still off: a revise with no instruction is a denial in another label.
    expect(revise.disabled).toBe(true);
    expect(edit.disabled).toBe(true);

    fireEvent.change(within(card).getByLabelText('revision feedback'), {
      target: { value: 'split the migration out' },
    });
    expect(revise.disabled).toBe(false);
    fireEvent.click(revise);
    await waitFor(() => expect(fake.decisions).toHaveLength(1));
    expect(fake.decisions[0]).toEqual({
      id: 'ap-c',
      body: { outcome: 'revise', rationale: 'the plan is wrong', feedback: 'split the migration out' },
    });
  });

  it('sends the plan textarea’s contents as an edit-plan', async () => {
    const fake = new FakeClient(TOKEN);
    fake.approvals = [approval('ap-c', { gateKey: 'agent_path.clarification', stageId: 'plan' })];
    mount(fake, { path: '/approvals' });

    const card = (await screen.findAllByRole('article'))[0]!;
    const edit = within(card).getByRole('button', { name: 'Edit plan' }) as HTMLButtonElement;
    // An empty plan is not an edit, so the button stays off until something is written.
    expect(edit.disabled).toBe(true);

    fireEvent.change(within(card).getByLabelText(/Rationale/), { target: { value: 'the plan is wrong' } });
    expect(edit.disabled).toBe(true);

    fireEvent.change(within(card).getByLabelText('plan text'), {
      target: { value: '1. do the thing' },
    });
    expect(edit.disabled).toBe(false);
    fireEvent.click(edit);
    await waitFor(() => expect(fake.decisions).toHaveLength(1));
    // The console sends `edit-plan`; the API stores it as `edited`, and the fake does the same.
    expect(fake.decisions[0]).toEqual({
      id: 'ap-c',
      body: { outcome: 'edit-plan', rationale: 'the plan is wrong', plan: '1. do the thing' },
    });
  });

  it('shows the plan on the Plan tab, read-only once nothing is pending', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-p', 'succeeded')];
    fake.events = [
      {
        seq: 1,
        actor: 'operator',
        type: 'stage.succeeded',
        payload: { key: 'plan', detail: '1. Write the endpoint\n2. Add the test' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    fake.approvals = [
      approval('ap-c', {
        runId: 'run-p',
        gateKey: 'agent_path.clarification',
        stageId: 'plan',
        decidedAt: 1,
        outcome: 'approved',
      }),
    ];
    mount(fake, { path: '/runs/run-p' });

    fireEvent.click(await screen.findByRole('button', { name: 'plan' }));
    const plan = await screen.findByLabelText('plan text');
    expect(plan.textContent).toBe('1. Write the endpoint\n2. Add the test');
    // Read-only: the plan stage succeeded and no clarification is pending, so the coder already has it.
    expect(screen.queryByLabelText('plan draft')).toBeNull();
    // The author is stated, and this one came from the planner.
    expect(screen.getByText('authored by the planner')).toBeTruthy();
  });

  it('opens the plan as an editable draft while a clarification is pending', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-p', 'running')];
    fake.events = [
      {
        seq: 1,
        actor: 'operator',
        type: 'stage.succeeded',
        payload: { key: 'plan', detail: '1. the planner’s plan' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    fake.approvals = [
      approval('ap-c', { runId: 'run-p', gateKey: 'agent_path.clarification', stageId: 'plan' }),
    ];
    mount(fake, { path: '/runs/run-p' });

    fireEvent.click(await screen.findByRole('button', { name: 'plan' }));
    const draft = (await screen.findByLabelText('plan draft')) as HTMLTextAreaElement;
    expect(draft.value).toBe('1. the planner’s plan');
    // A pending clarification means the plan can still change, so it is not the read-only view.
    expect(screen.queryByLabelText('plan text')).toBeNull();
  });

  it('shows both plans in order when a run was revised, and says who authored the newest one', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-p', 'running')];
    fake.events = [
      {
        seq: 1,
        actor: 'operator',
        type: 'stage.succeeded',
        payload: { key: 'plan', detail: 'Plan A: export HTML' },
        at: '2026-10-16T10:00:00.000Z',
      },
      {
        seq: 2,
        actor: 'agent-path:run-p',
        type: 'agent_path.revised',
        payload: { runId: 'run-p', revision: 1, feedback: 'make it a PDF', previousPlan: 'Plan A: export HTML' },
        at: '2026-10-16T10:01:00.000Z',
      },
      {
        seq: 3,
        actor: 'agent-path:run-p',
        type: 'agent_path.replanned',
        payload: { runId: 'run-p', revision: 1, plan: 'Plan B: export PDF' },
        at: '2026-10-16T10:02:00.000Z',
      },
      {
        seq: 4,
        actor: 'operator',
        type: 'agent_path.plan-edited',
        payload: { runId: 'run-p', plan: 'Plan C: the operator’s own text', revisions: 1 },
        at: '2026-10-16T10:03:00.000Z',
      },
    ];
    fake.approvals = [];
    mount(fake, { path: '/runs/run-p' });

    fireEvent.click(await screen.findByRole('button', { name: 'plan' }));
    // The revision history: the instruction, and the plan it produced, in order.
    expect(await screen.findByText('make it a PDF')).toBeTruthy();
    expect(screen.getByText('show the plan')).toBeTruthy();
    // `plan-edited` is what says a human wrote the plan the coder builds from.
    expect(screen.getByText('authored by you')).toBeTruthy();
  });

  it('shows the proposed plan while the gate is still open, not only after it closes', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-p', 'running')];
    // A live run: the plan stage has not succeeded yet (it waits on the gate), so the plan can only come
    // from the `agent_path.plan-proposed` event the planner appends before it waits.
    fake.events = [
      {
        seq: 1,
        actor: 'agent-path:run-p',
        type: 'agent_path.plan-proposed',
        payload: {
          runId: 'run-p',
          plan: '1. the plan you are being asked about',
          authoredBy: 'model',
          revisions: 0,
          openQuestions: ['Which page size?', 'Should a voided invoice export?'],
        },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    fake.approvals = [
      approval('ap-c', { runId: 'run-p', gateKey: 'agent_path.clarification', stageId: 'plan' }),
    ];
    mount(fake, { path: '/runs/run-p' });

    fireEvent.click(await screen.findByRole('button', { name: 'plan' }));
    const draft = (await screen.findByLabelText('plan draft')) as HTMLTextAreaElement;
    expect(draft.value).toBe('1. the plan you are being asked about');
  });

  it('says there is no plan yet rather than showing an empty one', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-p', 'pending')];
    fake.events = [];
    fake.approvals = [];
    mount(fake, { path: '/runs/run-p' });

    fireEvent.click(await screen.findByRole('button', { name: 'plan' }));
    expect(await screen.findByText('no plan yet — the planner has not run.')).toBeTruthy();
  });

  it('engages the kill switch on System Health only after an explicit confirmation, then shows the global banner', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/system' });
    fireEvent.change(await screen.findByLabelText('Reason'), {
      target: { value: 'runaway spend' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Engage/ }));
    expect(fake.switchCalls).toHaveLength(0);
    expect(screen.getByText('Engage the global kill switch?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(fake.switchCalls).toHaveLength(1));
    expect(fake.switchCalls[0]).toEqual({
      scope: 'global',
      scopeRef: null,
      enabled: true,
      reason: 'runaway spend',
    });
    expect(await screen.findByText(/Global kill switch engaged/)).toBeTruthy();
  });

  it('refuses a product switch without a product id, before anything is sent', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/system' });
    fireEvent.change(await screen.findByLabelText('Scope'), { target: { value: 'product' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'stop it' } });
    fireEvent.click(screen.getByRole('button', { name: /^Engage/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/scopeRef is required/);
    expect(fake.switchCalls).toHaveLength(0);
  });

  it('reports the measured aggregate on System Health, and a queue it has none of as unconfigured', async () => {
    const fake = new FakeClient(TOKEN);
    fake.alertList = [
      {
        seq: 3,
        at: '2026-10-16T10:00:00.000Z',
        alert: { rule: 'spend' },
        ackedBy: null,
        ackedAt: null,
      },
    ];
    mount(fake, { path: '/system' });

    const measurements = await screen.findByRole('region', { name: 'measurements' });
    expect(measurements.textContent).toContain('answering');
    expect(measurements.textContent).toContain('not configured');
    expect(measurements.textContent).toContain('no global stop');
    expect(measurements.textContent).toContain('1 unacknowledged');
    expect(measurements.textContent).toContain('agent path');
    // The console build is served by the API, so it says so rather than guessing.
    expect(measurements.textContent).toContain('Console');
    expect(measurements.textContent).toContain('served');
  });

  it('says a run is not recorded rather than showing it as pending', async () => {
    mount(new FakeClient(TOKEN), { path: '/runs/ghost' });
    expect(await screen.findByText(/is recorded/)).toBeTruthy();
    expect(screen.queryByText('pending', { selector: '.chip' })).toBeNull();
  });

  it('turns a described brief into the four agent-path stages, each carrying it', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.change(await screen.findByLabelText(/^Describe your idea/), {
      target: { value: 'Build a slugify function with tests.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    const body = fake.created[0]!;
    expect(body.kind).toBe('build');
    expect(body.stages.map((entry) => entry.key)).toEqual(['plan', 'code', 'test', 'review']);
    // The brief is carried verbatim, with the structural sentences the pickers add after it.
    for (const entry of body.stages) {
      expect(entry.params?.spec).toMatch(/^Build a slugify function with tests\./);
    }
  });

  it('names the project a run belongs to, and adds the chosen stack to the brief', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.change(await screen.findByLabelText(/^Describe your idea/), {
      target: { value: 'A booking tool for a small studio.' },
    });
    fireEvent.change(screen.getByLabelText(/^Project name/), { target: { value: 'StudioFlow' } });
    fireEvent.click(screen.getByRole('button', { name: 'Python' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    const body = fake.created[0]!;
    expect(body.productId).toBe('StudioFlow');
    expect(body.stages[0]?.params?.spec).toContain('Use Python 3 with the standard library only.');
  });

  it('refuses a brief too short to build from, before anything is sent', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.change(await screen.findByLabelText(/^Describe your idea/), {
      target: { value: 'do it' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/at least 10 characters/);
    expect(fake.created).toHaveLength(0);
  });

  it('turns a research request into the five research stages', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.click(await screen.findByRole('button', { name: 'Research' }));
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Find invoicing pains' } });
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: 'invoicing' } });
    fireEvent.change(screen.getByLabelText(/^Sources/), {
      target: { value: 'community https://forum.example/a\n\nhttps://site.example/b' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Continue to research/ }));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    const body = fake.created[0]!;
    expect(body.kind).toBe('research');
    expect(body.stages.map((entry) => entry.key)).toEqual([
      'scope',
      'discover',
      'collect',
      'normalize',
      'score',
    ]);
    expect(body.stages[0]?.params?.sources).toEqual([
      { url: 'https://forum.example/a', category: 'community' },
      { url: 'https://site.example/b', category: 'market' },
    ]);
  });

  it('adds the specify stage only when a build specification is asked for', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.click(await screen.findByRole('button', { name: 'Research' }));
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Find invoicing pains' } });
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: 'invoicing' } });
    fireEvent.change(screen.getByLabelText(/^Sources/), {
      target: { value: 'community https://forum.example/a' },
    });
    fireEvent.click(
      screen.getByLabelText('Draft a build specification from the top problem, for my approval'),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Continue to research/ }));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    const stages = fake.created[0]!.stages;
    expect(stages.map((entry) => entry.key)).toEqual([
      'scope',
      'discover',
      'collect',
      'normalize',
      'score',
      'concept',
      'specify',
    ]);
    expect(stages.find((entry) => entry.key === 'specify')).toMatchObject({
      action: 'generate',
      resource: 'research:specification',
    });
  });

  it('starts a product run that builds the approved brief, only with both boxes ticked', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.click(await screen.findByRole('button', { name: 'Research' }));
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Find invoicing pains' } });
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: 'invoicing' } });
    fireEvent.change(screen.getByLabelText(/^Sources/), {
      target: { value: 'community https://forum.example/a' },
    });
    // The build option exists only once a brief is drafted: there is nothing to build without one.
    expect(screen.queryByLabelText(/Then build it in this run/)).toBeNull();
    fireEvent.click(
      screen.getByLabelText('Draft a build specification from the top problem, for my approval'),
    );
    fireEvent.click(screen.getByLabelText(/Then build it in this run/));
    fireEvent.click(screen.getByRole('button', { name: /^Continue to research/ }));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    const body = fake.created[0]!;
    expect(body.kind).toBe('product');
    expect(body.stages.map((entry) => entry.key)).toEqual([
      'scope',
      'discover',
      'collect',
      'normalize',
      'score',
      'concept',
      'specify',
      'plan',
      'code',
      'test',
      'review',
    ]);
    expect(body.stages.find((entry) => entry.key === 'plan')?.params).toEqual({
      adoptedScope: true,
    });
  });

  it('builds a research run\u2019s approved scope as a new run that carries no spec of its own', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [{ ...run('run-r', 'succeeded'), kind: 'research' }];
    fake.events = [
      {
        seq: 7,
        actor: 'system:research',
        type: 'research.scope_adopted',
        payload: { runId: 'run-r', title: 'Quick invoices', brief: '# Quick invoices' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    mount(fake, { path: '/runs/run-r' });

    fireEvent.click(await screen.findByRole('button', { name: 'Build from this scope' }));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    const body = fake.created[0]!;
    expect(body.kind).toBe('build');
    expect(body.stages.map((entry) => entry.key)).toEqual(['plan', 'code', 'test', 'review']);
    for (const entry of body.stages) {
      expect(entry.params).toEqual({ adoptedScope: true, scopeRun: 'run-r' });
    }
  });

  it('offers no separate build for a run without an adopted scope, or for a product run', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-plain', 'succeeded'), { ...run('run-prod', 'running'), kind: 'product' }];
    fake.events = [
      {
        seq: 1,
        actor: 'system:research',
        type: 'research.scope_adopted',
        payload: { runId: 'run-prod', title: 'Quick invoices', brief: '# Quick invoices' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    mount(fake, { path: '/runs/run-prod' });
    expect(await screen.findByRole('heading', { name: 'Run details' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Build from this scope' })).toBeNull();
    cleanup();

    fake.events = [];
    mount(fake, { path: '/runs/run-plain' });
    expect(await screen.findByRole('heading', { name: 'Run details' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Build from this scope' })).toBeNull();
  });

  it('names a source line it cannot read instead of dropping it', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.click(await screen.findByRole('button', { name: 'Research' }));
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Find invoicing pains' } });
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: 'invoicing' } });
    fireEvent.change(screen.getByLabelText(/^Sources/), {
      target: { value: 'http://insecure.example/a' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Continue to research/ }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/Not a source line/);
    expect(fake.created).toHaveLength(0);
  });

  it('still takes explicit stages under Advanced', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.click(await screen.findByRole('button', { name: 'Advanced: stages' }));
    fireEvent.change(screen.getByLabelText(/^Stages \(JSON\)/), {
      target: { value: '[{"key":"build","action":"write","resource":"repo"}]' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    expect(fake.created[0]?.stages).toEqual([{ key: 'build', action: 'write', resource: 'repo' }]);
  });

  it('shows a stage detail as text, with its line breaks, apart from the rest of the payload', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-p', 'succeeded')];
    fake.events = [
      {
        seq: 1,
        actor: 'operator',
        type: 'stage.succeeded',
        payload: { key: 'plan', detail: '1. Write it\n2. Test it' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    mount(fake, { path: '/runs/run-p' });

    const detail = await screen.findByText(/1\. Write it/, { selector: 'pre.detail' });
    expect(detail.textContent).toBe('1. Write it\n2. Test it');
    expect(screen.getByText(/"key": "plan"/).textContent).not.toContain('detail');
  });

  it('sums a run\u2019s model usage by stage, and names calls whose cost was not reported', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-m', 'succeeded')];
    const usage = (seq: number, stage: string, costUsd: number | null) => ({
      seq,
      actor: 'agent-path:run-m',
      type: 'model.usage',
      payload: {
        runId: 'run-m',
        stage,
        role: 'coder',
        tokensIn: costUsd === null ? null : 1000,
        cachedTokensIn: costUsd === null ? null : 800,
        tokensOut: costUsd === null ? null : 200,
        costUsd,
      },
      at: '2026-10-16T10:00:00.000Z',
    });
    fake.events = [usage(1, 'plan', 0.0015), usage(2, 'code', 0.0025), usage(3, 'code', null)];
    mount(fake, { path: '/runs/run-m' });

    const panel = await screen.findByRole('region', { name: 'model usage' });
    expect(panel.textContent).toContain('$0.0040 over 3 calls');
    expect(panel.textContent).toContain('2,000 tokens in (1,600 cached)');
    expect(panel.textContent).toContain('The cost of 1 call was not reported');
    const rows = within(panel).getAllByRole('row');
    expect(rows.map((row) => row.textContent)).toEqual([
      'StageCallsCostTokens inTokens out',
      'plan1$0.00151,000200',
      'code2$0.00251,000200',
    ]);
  });

  it('shows how an adaptive run was routed, what made it climb, and the newest outcome', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-d', 'unresolved')];
    const outcome = (seq: number, payload: Record<string, unknown>) => ({
      seq,
      actor: 'agent-path:run-d',
      type: 'orchestration.outcome',
      payload: { runId: 'run-d', ...payload },
      at: '2026-10-20T10:00:00.000Z',
    });
    fake.events = [
      outcome(1, { outcome: 'failed', routerVersion: 'router@1' }),
      outcome(2, {
        routerVersion: 'router@1',
        decision: { strategy: 'direct', reasons: ['small, plain and tested \u2014 direct'] },
        finalStrategy: 'checked',
        escalations: [
          {
            from: 'direct',
            to: 'checked',
            trigger: 'checks-failed',
            attempt: 1,
            detail: 'build failed',
          },
        ],
        anomalies: [{ kind: 'stalled-checks', attempt: 2, detail: 'same failures' }],
        stopReason: 'no-progress',
        outcome: 'unresolved',
        failureCause: 'the loop stopped making progress',
        revisionsUsed: 2,
      }),
    ];
    mount(fake, { path: '/runs/run-d' });

    const panel = await screen.findByRole('region', { name: 'orchestration' });
    expect(panel.textContent).toContain(
      'Routed direct by router@1 \u00b7 ended checked \u00b7 outcome unresolved \u00b7 revisions 2',
    );
    expect(panel.textContent).toContain('small, plain and tested \u2014 direct');
    expect(
      within(panel)
        .getAllByRole('row')
        .map((row) => row.textContent),
    ).toEqual(['ClimbTriggerAttemptDetail', 'direct \u2192 checkedchecks-failed1build failed']);
    expect(panel.textContent).toContain('Anomalies: stalled-checks at attempt 2');
    expect(panel.textContent).toContain('Stopped: no-progress');
    expect(panel.textContent).toContain('decided this run 2 times');
  });

  it('shows no orchestration panel for a run with no outcome event', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-f', 'succeeded')];
    mount(fake, { path: '/runs/run-f' });
    await screen.findByText('run-f');
    expect(screen.queryByRole('region', { name: 'orchestration' })).toBeNull();
  });

  it('shows no usage panel for a run that recorded no model call', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-n', 'succeeded')];
    mount(fake, { path: '/runs/run-n' });
    await screen.findByText('run-n');
    expect(screen.queryByRole('region', { name: 'model usage' })).toBeNull();
  });

  it('shows each gate\u2019s decision history as analysis, naming a one-sided gate', async () => {
    const fake = new FakeClient(TOKEN);
    fake.gateHistory = {
      decisionsRead: 12,
      patterns: [
        {
          gateKey: 'deploy.staging',
          decided: 12,
          approved: 12,
          denied: 0,
          edited: 0,
          escalated: 0,
          medianLatencyMs: 42_000,
          pattern: 'always-approved',
          note: 'approved in all 12 decisions: worth asking whether this gate still earns its interruption',
        },
      ],
    };
    mount(fake, { path: '/approvals' });

    const panel = await screen.findByRole('region', { name: 'gate history' });
    expect(panel.textContent).toContain('From the last 12 decisions. Analysis only');
    expect(within(panel).getAllByRole('row')[1]?.textContent).toBe(
      'deploy.staging1212042 salways-approved',
    );
    expect(panel.textContent).toContain(
      'worth asking whether this gate still earns its interruption',
    );
  });

  it('groups the runs that share a product id on Projects, and derives nothing else', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [
      run('run-s1', 'running', 'studioflow'),
      run('run-s2', 'succeeded', 'studioflow'),
      run('run-x', 'failed', null),
    ];
    mount(fake, { path: '/projects' });

    await screen.findByText('studioflow');
    const row = screen.getByLabelText('project studioflow');
    expect(row.textContent).toContain('2 runs');
    expect(row.textContent).toContain('1 in flight');
    expect(row.textContent).toContain('running');
    // Spend that was never recorded is an em dash, not $0.00.
    expect(within(row).getByTitle(/No model usage was recorded/)).toBeTruthy();
    expect(screen.getByLabelText('project unassigned')).toBeTruthy();
  });

  it('lists stored knowledge by layer and marks the items that are stale or failures', async () => {
    const fake = new FakeClient(TOKEN);
    fake.knowledgeItems = [
      knowledgeItem('k1'),
      knowledgeItem('k2', { layer: 'global', hasFailure: true, statement: 'the build broke here' }),
      knowledgeItem('k3', { stale: true }),
    ];
    mount(fake, { path: '/knowledge' });

    const projectLayer = await screen.findByRole('region', { name: 'knowledge layer project' });
    expect(projectLayer.textContent).toContain('what the run learned, k1');
    expect(projectLayer.textContent).toContain('what the run learned, k3');
    expect(projectLayer.textContent).toContain('stale');
    const globalLayer = screen.getByRole('region', { name: 'knowledge layer global' });
    expect(globalLayer.textContent).toContain('failure');
  });

  it('reports the effective configuration on Settings without a secret in it', async () => {
    mount(new FakeClient(TOKEN), { path: '/settings' });

    const models = await screen.findByRole('region', { name: 'models' });
    expect(models.textContent).toContain('deepseek/deepseek-v4.1-flash');
    expect(models.textContent).toContain('z-ai/glm-5.3-flash');
    expect(models.textContent).toContain('api.commandcode.ai');
    expect(models.textContent).toContain('$1.00');
    expect(screen.getByRole('region', { name: 'sandbox' }).textContent).toContain('node:22-alpine');
  });

  it('summarises the workspace on Home from the routes the API exposes', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-h', 'running', 'studioflow')];
    fake.events = [
      {
        seq: 1,
        actor: 'agent-path:run-h',
        type: 'stage.succeeded',
        payload: { key: 'plan', detail: 'planned' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    mount(fake);

    // Each card resolves on its own query, so each is waited on rather than read at first paint.
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'recent projects' }).textContent).toContain(
        'studioflow',
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'system health' }).textContent).toContain(
        'All operational',
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'recent activity' }).textContent).toContain(
        "Stage 'plan' completed",
      ),
    );
    expect(screen.getByRole('region', { name: 'build pipeline' }).textContent).toContain('run-h');
  });

  it('warns that an unresolved run has an unknown outcome', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-u', 'unresolved')];
    mount(fake, { path: '/runs/run-u' });
    expect(await screen.findByText(/outcome is unknown/)).toBeTruthy();
  });

  it('enables Deploy only on a succeeded run whose review accepted the work', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-ok', 'succeeded', 'slugify-live')];
    fake.events = [
      {
        seq: 1,
        actor: 'agent-path:run-ok',
        type: 'stage.succeeded',
        payload: { runId: 'run-ok', key: 'review', detail: 'accepted (2 advisory finding(s))' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    mount(fake, { path: '/runs/run-ok' });

    const card = await screen.findByRole('region', { name: 'deployment' });
    const button = within(card).getByRole('button', { name: 'Deploy to staging' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(button);
    await waitFor(() => expect(fake.deployRequests).toHaveLength(1));
    expect(fake.deployRequests[0]).toEqual({
      runId: 'run-ok',
      // The console names *what* and *where*; it never names a release or an approval.
      body: { service: 'product', environment: 'staging' },
    });
  });

  it('disables Deploy with the reason shown when the run is not succeeded', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-bad', 'failed', 'slugify-live')];
    mount(fake, { path: '/runs/run-bad' });

    const card = await screen.findByRole('region', { name: 'deployment' });
    const button = within(card).getByRole('button', { name: 'Deploy to staging' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
    // The refusal the worker would apply is stated before the click, not discovered after it.
    expect(card.textContent).toContain('the run failed, so nothing it wrote was accepted');
    expect(card.textContent).toContain('only a succeeded run can be deployed');
    expect(fake.deployRequests).toHaveLength(0);
  });

  it('disables Deploy when a succeeded run recorded no accepting review', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-norev', 'succeeded', 'slugify-live')];
    fake.events = [
      {
        seq: 1,
        actor: 'agent-path:run-norev',
        type: 'stage.failed',
        payload: { runId: 'run-norev', key: 'review', detail: 'adversarial review rejected it' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    mount(fake, { path: '/runs/run-norev' });

    const card = await screen.findByRole('region', { name: 'deployment' });
    const button = within(card).getByRole('button', { name: 'Deploy to staging' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
    expect(card.textContent).toContain('the review did not accept the work');
  });

  it('shows the deployment record\u2019s own state and reason, never collapsing it into a run status', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-blocked', 'succeeded', 'slugify-live')];
    fake.events = [
      {
        seq: 1,
        actor: 'agent-path:run-blocked',
        type: 'stage.succeeded',
        payload: { runId: 'run-blocked', key: 'review', detail: 'accepted' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    fake.byProduct.set('slugify-live', [
      {
        deploymentId: 'dep-blocked-1',
        runId: 'run-blocked',
        target: { projectId: 'slugify-live', environment: 'staging', service: 'product' },
        release: {
          releaseId: 'rel-1',
          artifactId: 'img:rel-1',
          digest: 'a'.repeat(64),
          source: 'img:rel-1',
          verification: { passed: true, reference: 'review:h' },
        },
        strategy: null,
        rollbackOf: null,
        mechanism: null,
        state: 'blocked',
        reason: 'irreversible action \u2018deploy\u2019 requires confirmation; no approval is recorded',
        provider: 'docker-compose',
        providerDeploymentId: null,
        endpoint: null,
        findings: [],
        verification: null,
        createdAt: '2026-10-16T10:00:00.000Z',
        updatedAt: '2026-10-16T10:00:01.000Z',
      },
    ]);
    mount(fake, { path: '/runs/run-blocked' });

    const card = await screen.findByRole('region', { name: 'deployment' });
    // The record arrives on its own query, so it is waited for rather than read at first paint.
    await waitFor(() => expect(card.textContent).toContain('dep-blocked-1'));
    expect(card.textContent).toContain('blocked');
    expect(card.textContent).toContain('no approval is recorded');
    // A blocked deployment is waiting on a human, and is not a failure.
    expect(card.textContent).not.toContain('failed');
  });

  it('says a deploy cannot be requested when the API has no deployment wiring', async () => {
    const fake = new FakeClient(TOKEN);
    fake.deploymentsUnwired = true;
    fake.runs = [run('run-container', 'succeeded', 'slugify-live')];
    fake.events = [
      {
        seq: 1,
        actor: 'agent-path:run-container',
        type: 'stage.succeeded',
        payload: { runId: 'run-container', key: 'review', detail: 'accepted' },
        at: '2026-10-16T10:00:00.000Z',
      },
    ];
    mount(fake, { path: '/runs/run-container' });

    const card = await screen.findByRole('region', { name: 'deployment' });
    await waitFor(() =>
      expect(card.textContent).toContain('no deployment wiring'),
    );
    expect(
      (within(card).getByRole('button', { name: 'Deploy to staging' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('links a successfully deployed project to its proxied product on Projects', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-live', 'succeeded', 'slugify-live')];
    fake.byProduct.set('slugify-live', [
      {
        deploymentId: 'dep-live-1',
        runId: 'run-live',
        target: { projectId: 'slugify-live', environment: 'staging', service: 'product' },
        release: {
          releaseId: 'rel-1',
          artifactId: 'img:rel-1',
          digest: 'a'.repeat(64),
          source: 'img:rel-1',
          verification: { passed: true, reference: 'review:h' },
        },
        strategy: null,
        rollbackOf: null,
        mechanism: null,
        state: 'succeeded',
        reason: 'verified',
        provider: 'docker-compose',
        providerDeploymentId: 'container-1',
        endpoint: { host: '127.0.0.1', port: 54_231 },
        findings: [],
        verification: { outcome: 'verified', checks: [] },
        createdAt: '2026-10-16T10:00:00.000Z',
        updatedAt: '2026-10-16T10:00:05.000Z',
      },
    ]);
    mount(fake, { path: '/projects' });

    const row = await screen.findByLabelText('project slugify-live');
    await waitFor(() => expect(row.textContent).toContain('deployed'));
    // One origin: the product is reached through the API's proxy, not a second published port.
    const open = within(row).getByRole('link', { name: /Open \u2197/ });
    expect(open.getAttribute('href')).toBe('/apps/slugify-live/');
  });

  it('marks a project whose deployment needs attention rather than calling it deployed', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-attn', 'succeeded', 'slugify-live')];
    fake.byProduct.set('slugify-live', [
      {
        deploymentId: 'dep-rejected-1',
        runId: 'run-attn',
        target: { projectId: 'slugify-live', environment: 'staging', service: 'product' },
        release: {
          releaseId: 'rel-1',
          artifactId: 'img:rel-1',
          digest: 'a'.repeat(64),
          source: 'img:rel-1',
          verification: { passed: true, reference: 'review:h' },
        },
        strategy: null,
        rollbackOf: null,
        mechanism: null,
        state: 'rejected',
        reason: "deny-by-default: action 'deploy' is not allowed",
        provider: 'docker-compose',
        providerDeploymentId: null,
        endpoint: null,
        findings: [],
        verification: null,
        createdAt: '2026-10-16T10:00:00.000Z',
        updatedAt: '2026-10-16T10:00:01.000Z',
      },
    ]);
    mount(fake, { path: '/projects' });

    const row = await screen.findByLabelText('project slugify-live');
    await waitFor(() => expect(row.textContent).toContain('attention'));
    expect(row.textContent).not.toContain('deployed');
    // Nothing is live, so there is no product link to offer.
    expect(within(row).queryByRole('link', { name: /Open \u2197/ })).toBeNull();
  });
});
