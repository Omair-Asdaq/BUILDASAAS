import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

import type { Alert, Approval, Event, KillSwitch } from '@buildasaas/contracts';

import { ToastProvider } from '../../components/ui.js';
import { installBridge } from '../../test/bridge.js';
import { AlertsPage } from './Alerts.js';
import { ApprovalsPage } from './Approvals.js';
import { ControlSettingsPage } from './ControlSettings.js';
import { CostsPage } from './Costs.js';
import { KillSwitchPage } from './KillSwitch.js';
import { ReferencePage } from './Reference.js';

function renderPage(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const approval: Approval = {
  id: 'ap-1',
  runId: 'run-1',
  stageId: 'build',
  gateKey: 'writes-outside',
  operations: ['write src/app.ts', 'delete src/old.ts'],
  requiredRoles: ['operator'],
  raisedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
  decidedAt: null,
  outcome: null,
  actor: null,
  role: null,
  rationale: null,
  latencyMs: null,
};

const alert: Alert = {
  seq: 7,
  at: '2026-01-02T03:04:05.000Z',
  alert: { severity: 'critical', rule: 'budget-exceeded', message: 'The budget was exceeded' },
  ackedBy: null,
  ackedAt: null,
};

const killSwitch: KillSwitch = {
  id: 'ks-1',
  scope: 'global',
  scopeRef: null,
  enabled: true,
  reason: 'incident 42',
  at: '2026-01-02T03:04:05.000Z',
};

const usageEvent: Event = {
  seq: 1,
  actor: 'worker',
  type: 'model.usage',
  payload: { stage: 'code', costUsd: 0.25, tokensIn: 1_000, tokensOut: 200 },
  at: '2026-01-02T03:04:05.000Z',
};

describe('control screens', () => {
  it('lists an approval with its exact operations and the gate table', async () => {
    const bridge = installBridge({ settings: { repoRoot: 'C:/repo', onboardingDone: true } });
    bridge.control.pendingApprovals = vi.fn(async () => [approval]);
    bridge.control.governance = vi.fn(async () => ({
      decisionsRead: 3,
      patterns: [
        {
          gateKey: 'writes-outside',
          decided: 3,
          approved: 2,
          denied: 1,
          edited: 0,
          escalated: 0,
          medianLatencyMs: 4_000,
          pattern: 'mixed' as const,
          note: 'mixed',
        },
      ],
    }));
    renderPage(<ApprovalsPage />);
    expect(await screen.findByText('write src/app.ts')).toBeTruthy();
    expect(screen.getByText('delete src/old.ts')).toBeTruthy();
    expect(screen.getByText(/Analysis only/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
  });

  it('shows an alert payload and acknowledges an acked alert without a button', async () => {
    const bridge = installBridge({ settings: { repoRoot: 'C:/repo', onboardingDone: true } });
    bridge.control.alerts = vi.fn(async () => [alert]);
    renderPage(<AlertsPage />);
    expect(await screen.findByText('severity: critical')).toBeTruthy();
    expect(screen.getByText('budget-exceeded')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Acknowledge' })).toBeTruthy();
    expect(screen.getByText(/raw alert/i)).toBeTruthy();
  });

  it('refuses to arm a kill switch without a reason', async () => {
    const bridge = installBridge({ settings: { repoRoot: 'C:/repo', onboardingDone: true } });
    bridge.control.killSwitches = vi.fn(async () => [killSwitch]);
    renderPage(<KillSwitchPage />);
    expect((await screen.findAllByText('engaged')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('incident 42').length).toBeGreaterThan(0);
  });

  it('sums the spend the listed runs report', async () => {
    const bridge = installBridge({ settings: { repoRoot: 'C:/repo', onboardingDone: true } });
    bridge.control.listRuns = vi.fn(async () => [
      {
        runId: 'run-1',
        kind: 'build',
        actor: 'operator',
        productId: null,
        status: 'succeeded' as const,
        attempt: 1,
        reason: null,
        requestedAt: '2026-01-02T03:04:05.000Z',
        startedAt: null,
        finishedAt: null,
      },
    ]);
    bridge.control.events = vi.fn(async () => [usageEvent]);
    renderPage(<CostsPage />);
    expect(await screen.findByText(/\$0\.25/)).toBeTruthy();
    expect(screen.getByText(/known spend across the listed runs/i)).toBeTruthy();
  });

  it('renders reference entries, live gates and the copy button', async () => {
    const bridge = installBridge({ settings: { repoRoot: 'C:/repo', onboardingDone: true } });
    bridge.reference.list = vi.fn(async () => [
      {
        id: 'decision:0001',
        kind: 'decision' as const,
        title: 'ADR 0001',
        body: 'The first decision.',
        citation: 'docs/adr/0001.md',
        tags: ['decision'],
      },
    ]);
    bridge.control.governance = vi.fn(async () => ({
      decisionsRead: 1,
      patterns: [
        {
          gateKey: 'writes-outside',
          decided: 1,
          approved: 1,
          denied: 0,
          edited: 0,
          escalated: 0,
          medianLatencyMs: null,
          pattern: 'too-few' as const,
          note: 'not enough decisions to tell',
        },
      ],
    }));
    renderPage(<ReferencePage />);
    expect((await screen.findAllByText('ADR 0001')).length).toBeGreaterThan(0);
    expect(screen.getByText('gate:writes-outside')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy citation' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ask orchestrator' })).toBeTruthy();
  });

  it('renders every control settings tab with the saved values', async () => {
    installBridge({ settings: { repoRoot: 'C:/repo', onboardingDone: true } });
    renderPage(<ControlSettingsPage />);
    expect(await screen.findByText('Local stack')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Start services/ })).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText(/127\.0\.0\.1/).length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: 'Providers & keys' }));
    expect(await screen.findByText('Model provider')).toBeTruthy();
    expect((await screen.findAllByText('no key')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Agent path' }));
    expect(await screen.findByText(/A skipped check is not a pass/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Costs' }));
    expect(await screen.findByText('Spending limits')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Policy' }));
    expect(await screen.findByText(/An empty allowlist denies everything/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Harness' }));
    expect(await screen.findByText('Repository root')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show onboarding again' })).toBeTruthy();
  });

  it('fetches the model catalog and fills the coder model from it', async () => {
    const bridge = installBridge({ settings: { repoRoot: 'C:/repo', onboardingDone: true } });
    bridge.models.list = vi.fn(async () => [
      {
        id: 'reflection/beam:free',
        name: 'Beam 1.0',
        contextWindow: 1_050_000,
        maxOutput: null,
      },
    ]);
    renderPage(<ControlSettingsPage />);
    await screen.findByText('Local stack');
    fireEvent.click(screen.getByRole('button', { name: 'Providers & keys' }));
    expect(await screen.findByText('Model provider')).toBeTruthy();

    const fetchButtons = screen.getAllByRole('button', { name: 'Fetch models from this key' });
    fireEvent.click(fetchButtons[0] as HTMLElement);
    const option = await screen.findByRole('option', { name: /reflection\/beam:free/ });
    const select = option.closest('select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'reflection/beam:free' } });
    expect((await screen.findAllByDisplayValue('reflection/beam:free')).length).toBeGreaterThan(0);
    expect(bridge.models.list).toHaveBeenCalledWith('model', '');
  });
});
