import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { Approval, Event, Run } from '@buildasaas/contracts';
import type { ResearchDiscoveryArtifact, ResearchReportArtifact } from '@buildasaas/runtime';

import { ToastProvider } from '../../components/ui.js';
import { CliProvider } from '../../hooks.js';
import type { Project, RunArtifacts } from '../../../shared/ipc.js';
import { installBridge } from '../../test/bridge.js';
import { ControlHome } from './ControlHome.js';
import { NewRun } from './NewRun.js';
import { Projects } from './Projects.js';
import { RunDetail } from './RunDetail.js';
import { Runs } from './Runs.js';

function mount(ui: ReactElement, path = '/'): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CliProvider>
          <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
        </CliProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const project: Project = {
  id: 'p-demo-1',
  name: 'Demo',
  root: 'C:/projects/demo',
  createdAt: '2026-10-26T12:00:00.000Z',
  updatedAt: '2026-10-26T12:00:00.000Z',
  status: 'active',
  gitInitialized: true,
  lastRunId: 'run-1',
};

const run: Run = {
  runId: 'run-1',
  kind: 'build',
  actor: 'operator',
  productId: 'p-demo-1',
  status: 'succeeded',
  attempt: 1,
  reason: null,
  requestedAt: '2026-10-26T12:00:00.000Z',
  startedAt: '2026-10-26T12:00:10.000Z',
  finishedAt: '2026-10-26T12:01:10.000Z',
};

const events: Event[] = [
  {
    seq: 1,
    actor: 'agent-path:run-1',
    type: 'stage.succeeded',
    payload: { runId: 'run-1', key: 'plan', detail: '1. Build it\n2. Test it' },
    at: '2026-10-26T12:00:20.000Z',
  },
  {
    seq: 2,
    actor: 'agent-path:run-1',
    type: 'model.usage',
    payload: {
      runId: 'run-1',
      stage: 'code',
      role: 'coder',
      specialist: 'coder',
      provider: 'openai',
      model: 'gpt-4.1',
      tokensIn: 1000,
      cachedTokensIn: 800,
      tokensOut: 200,
      costUsd: 0.0025,
      latencyMs: 1200,
      cached: false,
    },
    at: '2026-10-26T12:00:40.000Z',
  },
  {
    seq: 3,
    actor: 'agent-path:run-1',
    type: 'orchestration.outcome',
    payload: {
      runId: 'run-1',
      routerVersion: 'router@1',
      decision: { strategy: 'single', reasons: ['the task is small'] },
      finalStrategy: 'single',
      outcome: 'accepted',
      revisionsUsed: 0,
      escalations: [],
      anomalies: [],
    },
    at: '2026-10-26T12:01:00.000Z',
  },
];

const artifacts: RunArtifacts = {
  runId: 'run-1',
  projectId: 'p-demo-1',
  runRoot: 'C:/projects/demo/.buildasaas/runs/run-1',
  artifactsPath: 'C:/projects/demo/.buildasaas/runs/run-1/artifacts.jsonl',
  workspaceDir: 'C:/projects/demo/.buildasaas/runs/run-1/workspace',
  plan: {
    kind: 'plan',
    v: 1,
    typed: true,
    text: '1. Build it',
    conventions: ['ES modules'],
    steps: [{ text: 'Build it', files: ['src/a.js'] }],
    filesToChange: ['src/a.js'],
    acceptanceCriteria: ['it works'],
    openQuestions: [],
    specHash: 'abc',
  },
  builds: [
    {
      kind: 'build',
      v: 1,
      attempt: 1,
      summary: 'Wrote the module.',
      files: [{ path: 'src/a.js', before: null, after: 'export const a = 1;\n' }],
      checks: [{ name: 'test', status: 'passed', detail: 'ok' }],
      passed: true,
      qa: null,
      knownLimitations: [],
      upstream: null,
    },
  ],
  verification: {
    kind: 'verification',
    v: 1,
    accepted: true,
    independent: true,
    family: 'openai',
    findings: [],
    detail: 'Looks right.',
    upstream: 'def',
  },
  discovery: null,
  research: null,
  contexts: [
    {
      stage: 'plan',
      manifest: {
        policy: 'adaptive',
        policyVersion: 'context@1',
        stage: 'plan',
        budgetChars: 1000,
        usedChars: 500,
        included: [{ path: 'src/a.js', reason: 'named by the task', chars: 500, truncated: false }],
        omitted: [{ path: 'package-lock.json', reason: 'lockfile' }],
      },
    },
  ],
  files: [{ path: 'src/a.js', bytes: 20 }],
  readAt: '2026-10-26T12:02:00.000Z',
};

function withData(): void {
  const bridge = installBridge({
    settings: { repoRoot: 'C:/repo', onboardingDone: true, harnessDir: null },
  });
  bridge.projects.list = vi.fn(async () => [project]);
  bridge.projects.runs = vi.fn(async () => []);
  bridge.control.listRuns = vi.fn(async () => [run]);
  bridge.control.getRun = vi.fn(async () => run);
  bridge.control.events = vi.fn(async () => events);
  bridge.control.approvalsForRun = vi.fn(async () => [] as Approval[]);
  bridge.control.pendingApprovals = vi.fn(async () => [] as Approval[]);
  bridge.control.alerts = vi.fn(async () => []);
  bridge.control.health = vi.fn(async () => true);
  bridge.artifacts.load = vi.fn(async () => artifacts);
  bridge.artifacts.readFile = vi.fn(async () => 'export const a = 1;\n');
}

describe('control screens smoke', () => {
  it('selects an explicitly requested project ahead of the active default', async () => {
    withData();
    const bridge = window.harness;
    const second = { ...project, id: 'project-b', name: 'Project B', status: 'idle' as const };
    bridge.projects.list = vi.fn(async () => [project, second]);
    const saved = await bridge.settings.get();
    bridge.settings.get = vi.fn(async () => ({ ...saved, control: { ...saved.control, activeProjectId: project.id } }));
    mount(<NewRun />, '/runs/new?project=project-b');
    await waitFor(() => expect((screen.getByRole('combobox', { name: /^Project/ }) as HTMLSelectElement).value).toBe('project-b'));
  });
  it('renders the overview with empty state and setup', async () => {
    withData();
    mount(<ControlHome />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeTruthy();
    expect((await screen.findAllByText('Demo')).length).toBeGreaterThan(0);
    expect(await screen.findByRole('button', { name: /Start services/ })).toBeTruthy();
    expect(await screen.findByText(/\$0\.0025/)).toBeTruthy();
    expect(await screen.findByText('elevated')).toBeTruthy();
  });

  it('renders projects, runs and new run', async () => {
    withData();
    mount(<Projects />);
    expect(await screen.findByText('Demo')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /New project/ }));
    expect(await screen.findByRole('button', { name: /Create project/ })).toBeTruthy();
  });

  it('renders the runs table', async () => {
    withData();
    mount(<Runs />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Runs' })).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'run-1' })).toBeTruthy();
  });

  it('builds a run from a task in NewRun', async () => {
    withData();
    const bridge = window.harness;
    bridge.control.createRun = vi.fn(async () => ({
      runId: 'run-2',
      projectRun: {
        runId: 'run-2',
        projectId: 'p-demo-1',
        mode: 'task' as const,
        spec: 'Create slugify.js exporting slugify(text) with tests.',
        createdAt: '2026-10-26T12:03:00.000Z',
        status: 'pending' as const,
        criticality: null,
        promotedAt: null,
      },
    }));
    mount(<NewRun />);
    const task = await screen.findByLabelText(/^Task/);
    fireEvent.change(task, { target: { value: 'Create slugify.js exporting slugify(text) with tests.' } });
    expect(await screen.findByText('plan')).toBeTruthy();
    expect(screen.getByText('code')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Start run/ }));
    await waitFor(() => expect(bridge.control.createRun).toHaveBeenCalledTimes(1));
    const input = (bridge.control.createRun as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]?.[0];
    expect(input).toMatchObject({
      projectId: 'p-demo-1',
      mode: 'task',
      body: { kind: 'build' },
    });
  });

  it('starts a research run that finds its own sources with DuckDuckGo and no key', async () => {
    withData();
    const bridge = window.harness;
    const created: unknown[] = [];
    bridge.control.createRun = vi.fn(async (input: unknown) => {
      created.push(input);
      return {
        runId: 'run-3',
        projectRun: {
          runId: 'run-3',
          projectId: 'p-demo-1',
          mode: 'research' as const,
          spec: 'Find invoicing pains',
          createdAt: '2026-10-26T12:03:00.000Z',
          status: 'pending' as const,
          criticality: null,
          promotedAt: null,
        },
      };
    });
    mount(<NewRun />);
    fireEvent.click(await screen.findByRole('button', { name: /^Research$/ }));
    fireEvent.change(await screen.findByLabelText(/^Goal/), {
      target: { value: 'Find invoicing pains' },
    });
    fireEvent.change(screen.getByLabelText(/^Market/), { target: { value: 'invoicing' } });
    // The default source mode is auto, and the URL list is not shown at all.
    expect((screen.getByLabelText(/Where the sources come from/) as HTMLSelectElement).value).toBe('auto');
    expect(screen.queryByLabelText(/^Sources$/)).toBeNull();
    expect((await screen.findAllByText(/DuckDuckGo/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Start run/ }));
    await waitFor(() => expect(created).toHaveLength(1));
    const input = created[0] as {
      body: { kind: string; stages: { key: string; action: string; params: Record<string, unknown> }[] };
    };
    expect(input.body.kind).toBe('research');
    const discover = input.body.stages.find((stage) => stage.key === 'discover');
    expect(discover?.action).toBe('web_search');
    const request = discover?.params as {
      sources: unknown[];
      discovery: { mode: string; provider: string };
    };
    expect(request.sources).toEqual([]);
    expect(request.discovery).toMatchObject({ mode: 'auto', provider: 'auto' });
  });

  it('refuses supplied mode without a source, naming what is missing', async () => {
    withData();
    const bridge = window.harness;
    bridge.control.createRun = vi.fn();
    mount(<NewRun />);
    fireEvent.click(await screen.findByRole('button', { name: /^Research$/ }));
    fireEvent.change(await screen.findByLabelText(/^Goal/), {
      target: { value: 'Find invoicing pains' },
    });
    fireEvent.change(screen.getByLabelText(/^Market/), { target: { value: 'invoicing' } });
    fireEvent.change(screen.getByLabelText(/Where the sources come from/), {
      target: { value: 'supplied' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Start run/ }));
    expect(await screen.findByText(/Use at least one source/)).toBeTruthy();
    expect(bridge.control.createRun).not.toHaveBeenCalled();
  });

  it('disables automatic discovery when no search provider is enabled', async () => {
    withData();
    const bridge = window.harness;
    const saved = await bridge.settings.get();
    bridge.settings.get = vi.fn(async () => ({
      ...saved,
      control: {
        ...saved.control,
        searchProvider: 'none' as const,
        searchDuckduckgoEnabled: false,
      },
    }));
    mount(<NewRun />);
    fireEvent.click(await screen.findByRole('button', { name: /^Research$/ }));
    await waitFor(() =>
      expect(
        (screen.getByLabelText(/Where the sources come from/) as HTMLSelectElement).value,
      ).toBe('supplied'),
    );
    const auto = screen.getByRole('option', { name: /Find sources automatically/ }) as HTMLOptionElement;
    expect(auto.disabled).toBe(true);
    expect(screen.getByText(/No search provider is enabled/)).toBeTruthy();
  });

  it('renders discovered sources, their outcomes, findings and the research artifact', async () => {
    withData();
    const bridge = window.harness;
    const discovery: ResearchDiscoveryArtifact = {
      kind: 'research-discovery',
      v: 1,
      generatedAt: '2026-10-26T12:04:00.000Z',
      goal: 'Find invoicing pains',
      market: 'invoicing',
      mode: 'auto',
      provider: 'duckduckgo',
      attempts: [{ provider: 'duckduckgo', ok: true, error: null, resultCount: 1 }],
      queries: [
        { query: 'invoicing complaints', category: 'market', rationale: 'find demand' },
      ],
      candidates: [
        {
          url: 'https://example.com/invoicing',
          title: 'Invoicing review',
          host: 'example.com',
          category: 'market',
          rank: 1,
          status: 'included',
          reason: null,
          query: 'invoicing complaints',
          provider: 'duckduckgo',
        },
      ],
      sources: [
        {
          id: 'src-1',
          url: 'https://example.com/invoicing',
          category: 'market',
          reliability: 0.8,
          query: 'invoicing complaints',
          rank: 1,
          provider: 'duckduckgo',
        },
      ],
      coverage: { covered: ['market'], missing: [] },
      rounds: 1,
      detail: 'One source found.',
    };
    const research: ResearchReportArtifact = {
      kind: 'research-report',
      v: 1,
      generatedAt: '2026-10-26T12:05:00.000Z',
      goal: 'Find invoicing pains',
      market: 'invoicing',
      sources: [
        {
          id: 'src-1',
          url: 'https://example.com/invoicing',
          category: 'market',
          outcome: 'read',
          reason: null,
          characters: 4_200,
          evidence: 2,
          reliability: 0.8,
        },
        {
          id: 'src-2',
          url: 'https://example.com/blocked',
          category: 'market',
          outcome: 'failed',
          reason: 'HTTP 403',
          characters: 0,
          evidence: 0,
          reliability: 0.5,
        },
      ],
      findings: [
        {
          title: 'Manual invoicing is slow',
          score: 0.82,
          mentions: 3,
          severity: 0.7,
          sources: ['https://example.com/invoicing'],
          quotes: [
            {
              quote: 'Invoicing takes hours every month.',
              url: 'https://example.com/invoicing',
            },
          ],
        },
      ],
      extraction: { records: 2, unsupported: 0, malformed: 0, truncated: 0, failed: [] },
      gate: { evidenceComplete: true, unsourced: 0 },
      coverage: { covered: ['market'], missing: [] },
      rubricVersion: 'rubric@1',
      grouping: 'grouped',
    };
    bridge.artifacts.load = vi.fn(async () => ({
      ...artifacts,
      plan: null,
      builds: [],
      verification: null,
      discovery,
      research,
    }));
    mount(
      <Routes>
        <Route path="/runs/:runId" element={<RunDetail />} />
      </Routes>,
      '/runs/run-1',
    );
    fireEvent.click(await screen.findByRole('button', { name: /Sources/ }));
    expect(await screen.findByRole('heading', { name: 'Query plan' })).toBeTruthy();
    expect((await screen.findAllByText('https://example.com/invoicing')).length).toBeGreaterThan(0);
    expect(await screen.findByText('HTTP 403')).toBeTruthy();
    expect(await screen.findByText(/Manual invoicing is slow/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Artifacts/ }));
    expect(await screen.findByRole('heading', { name: 'Research report' })).toBeTruthy();
    expect(screen.queryByText('No plan artifact is recorded for this run.')).toBeNull();
  });

  it('renders every run tab from the run and its artifacts', async () => {
    withData();
    mount(
      <Routes>
        <Route path="/runs/:runId" element={<RunDetail />} />
      </Routes>,
      '/runs/run-1',
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'run-1' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Timeline/ }));
    expect(await screen.findByText(/#1/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Agent turns/ }));
    expect(await screen.findByRole('heading', { level: 3, name: /code · coder/ })).toBeTruthy();
    expect(await screen.findByText(/gpt-4\.1/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Artifacts/ }));
    expect(await screen.findByText('Wrote the module.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Context/ }));
    expect(await screen.findByText('lockfile')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Approvals/ }));
    expect(await screen.findByText('No approvals raised')).toBeTruthy();
  });
});
