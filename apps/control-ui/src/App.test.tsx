import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type {
  Alert,
  Approval,
  CreateRunBody,
  DecisionBody,
  Event,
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

  it('turns a research request into the four research stages', async () => {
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
      'collect',
      'normalize',
      'score',
    ]);
    expect(body.stages[0]?.params?.sources).toEqual([
      { url: 'https://forum.example/a', category: 'community' },
      { url: 'https://site.example/b', category: 'market' },
    ]);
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

  it('warns that an unresolved run has an unknown outcome', async () => {
    const fake = new FakeClient(TOKEN);
    fake.runs = [run('run-u', 'unresolved')];
    mount(fake, { path: '/runs/run-u' });
    expect(await screen.findByText(/outcome is unknown/)).toBeTruthy();
  });
});
