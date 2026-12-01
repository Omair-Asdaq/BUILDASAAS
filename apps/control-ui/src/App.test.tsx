import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type {
  Alert,
  Approval,
  CreateRunBody,
  DecisionBody,
  Event,
  GovernancePatterns,
  KillSwitch,
  Run,
  SetKillSwitchBody,
} from '@buildasaas/contracts';

import { App } from './App';
import { ApiError } from './api/client';
import type { ControlPlaneClient } from './api/client';

const TOKEN = 'good-token';

function run(runId: string, status: Run['status']): Run {
  return {
    runId,
    kind: 'build',
    actor: 'operator',
    productId: null,
    status,
    attempt: null,
    reason: status === 'unresolved' ? 'effect outcome unknown' : null,
    requestedAt: '2026-10-16T10:00:00.000Z',
    startedAt: null,
    finishedAt: null,
  };
}

function approval(id: string): Approval {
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
  };
}

/** The UI's port, backed by arrays; every call it receives is recorded for assertions. */
class FakeClient implements ControlPlaneClient {
  runs: Run[] = [];
  approvals: Approval[] = [];
  switches: KillSwitch[] = [];
  alertList: Alert[] = [];
  decisions: { id: string; body: DecisionBody }[] = [];
  switchCalls: SetKillSwitchBody[] = [];
  created: CreateRunBody[] = [];
  events: Event[] = [];
  gateHistory: GovernancePatterns = { decisionsRead: 0, patterns: [] };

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
      outcome: body.outcome,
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
  streamUrl(): string {
    return '/api/stream';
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
    expect(await screen.findByRole('heading', { name: 'Runs' })).toBeTruthy();
  });

  it('shows every run state as its own chip, with no merged "done"', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = (['pending', 'running', 'succeeded', 'failed', 'unresolved'] as const).map(
      (status) => run(`run-${status}`, status),
    );
    mount(fake);
    const table = await screen.findByRole('table');
    for (const status of ['pending', 'running', 'succeeded', 'failed', 'unresolved']) {
      const chip = within(table).getByText(status, { selector: '.chip' });
      expect(chip.className).toBe(`chip ${status}`);
    }
    expect(within(table).queryByText('done')).toBeNull();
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

  it('engages the kill switch only after an explicit confirmation, then shows the global banner', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/kill-switch' });

    fireEvent.change(await screen.findByLabelText('Reason'), {
      target: { value: 'runaway spend' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Engage…' }));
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
    expect(await screen.findByText(/Global kill switch engaged — runaway spend/)).toBeTruthy();
  });

  it('refuses a product switch without a product id, before anything is sent', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/kill-switch' });
    fireEvent.change(await screen.findByLabelText('Scope'), { target: { value: 'product' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'stop it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Engage…' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/scopeRef is required/);
    expect(fake.switchCalls).toHaveLength(0);
  });

  it('says a run is not recorded rather than showing it as pending', async () => {
    mount(new FakeClient(TOKEN), { path: '/runs/ghost' });
    expect(await screen.findByText(/is recorded/)).toBeTruthy();
    expect(screen.queryByText('pending', { selector: '.chip' })).toBeNull();
  });

  it('turns a described task into the four agent-path stages, each carrying it', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.change(await screen.findByLabelText('Task'), {
      target: { value: 'Build a slugify function with tests.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    const body = fake.created[0]!;
    expect(body.kind).toBe('build');
    expect(body.stages.map((entry) => entry.key)).toEqual(['plan', 'code', 'test', 'review']);
    expect(
      body.stages.every((entry) => entry.params?.spec === 'Build a slugify function with tests.'),
    ).toBe(true);
  });

  it('refuses a task too short to build from, before anything is sent', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.change(await screen.findByLabelText('Task'), { target: { value: 'do it' } });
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
    fireEvent.change(screen.getByLabelText('Sources (one per line)'), {
      target: { value: 'community https://forum.example/a\n\nhttps://site.example/b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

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
    fireEvent.change(screen.getByLabelText('Sources (one per line)'), {
      target: { value: 'community https://forum.example/a' },
    });
    fireEvent.click(
      screen.getByLabelText('Draft a build specification from the top problem, for my approval'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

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
    fireEvent.change(screen.getByLabelText('Sources (one per line)'), {
      target: { value: 'community https://forum.example/a' },
    });
    // The build option exists only once a brief is drafted: there is nothing to build without one.
    expect(screen.queryByLabelText(/Then build it in this run/)).toBeNull();
    fireEvent.click(
      screen.getByLabelText('Draft a build specification from the top problem, for my approval'),
    );
    fireEvent.click(screen.getByLabelText(/Then build it in this run/));
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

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

  it('builds a research run’s approved scope as a new run that carries no spec of its own', async () => {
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
    expect(await screen.findByRole('heading', { name: 'run-prod' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Build from this scope' })).toBeNull();
    cleanup();

    fake.events = [];
    mount(fake, { path: '/runs/run-plain' });
    expect(await screen.findByRole('heading', { name: 'run-plain' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Build from this scope' })).toBeNull();
  });

  it('names a source line it cannot read instead of dropping it', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.click(await screen.findByRole('button', { name: 'Research' }));
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Find invoicing pains' } });
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: 'invoicing' } });
    fireEvent.change(screen.getByLabelText('Sources (one per line)'), {
      target: { value: 'http://insecure.example/a' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/Not a source line/);
    expect(fake.created).toHaveLength(0);
  });

  it('still takes explicit stages under Advanced', async () => {
    const fake = new FakeClient(TOKEN);
    mount(fake, { path: '/runs/new' });

    fireEvent.click(await screen.findByRole('button', { name: 'Advanced: stages' }));
    fireEvent.change(screen.getByLabelText('Stages (JSON)'), {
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

  it('sums a run’s model usage by stage, and names calls whose cost was not reported', async () => {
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
        decision: { strategy: 'direct', reasons: ['small, plain and tested — direct'] },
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
      'Routed direct by router@1 · ended checked · outcome unresolved · revisions 2',
    );
    expect(panel.textContent).toContain('small, plain and tested — direct');
    expect(
      within(panel)
        .getAllByRole('row')
        .map((row) => row.textContent),
    ).toEqual(['ClimbTriggerAttemptDetail', 'direct → checkedchecks-failed1build failed']);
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

  it('shows each gate’s decision history as analysis, naming a one-sided gate', async () => {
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

  it('warns that an unresolved run has an unknown outcome', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-u', 'unresolved')];
    mount(fake, { path: '/runs/run-u' });
    expect(await screen.findByText(/outcome is unknown/)).toBeTruthy();
  });
});
