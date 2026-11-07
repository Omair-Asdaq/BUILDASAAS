import { useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';

import {
  AgentTaskSchema,
  CreateRunBodySchema,
  RESEARCH_MAX_SOURCES,
  RUN_KINDS,
  ResearchRequestSchema,
  SOURCE_CATEGORIES,
  agentPathStages,
  productStages,
  researchStages,
} from '@buildasaas/contracts';
import type {
  CreateRunBody,
  RESEARCH_SEARCH_PROVIDERS,
  ResearchSourceMode,
} from '@buildasaas/contracts';

import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Input,
  KeyValue,
  Page,
  Section,
  Select,
  Skeleton,
  Tabs,
  Textarea,
} from '../../components/ui.js';
import { useCreateRun, useProjects, useSecretsStatus } from '../../control/hooks.js';
import { fmtUsd, shortPath } from '../../format.js';
import { useSettings } from '../../hooks.js';
import type { ProjectRun } from '../../../shared/ipc.js';
import { errorMessage } from './shared.js';

type Mode = 'task' | 'research' | 'product' | 'advanced';
type RunKind = (typeof RUN_KINDS)[number];
type SourceCategory = (typeof SOURCE_CATEGORIES)[number];
type SearchProvider = (typeof RESEARCH_SEARCH_PROVIDERS)[number];

const EXAMPLE_TASK =
  'Create slugify.js exporting slugify(text) (ES module, no dependencies) that lowercases text, ' +
  'turns runs of spaces/punctuation into single hyphens and trims hyphens from both ends. ' +
  'Add slugify.test.js using node:test with at least 4 cases, and a package.json with "type":"module".';

const EXAMPLE_SOURCES = [
  'community https://news.ycombinator.com/item?id=…',
  'review https://…',
  'https://… (no category = market)',
].join('\n');

const EXAMPLE_STAGES = JSON.stringify([{ key: 'plan', action: 'read', resource: 'repo' }], null, 2);

const MODE_LABEL: Record<Mode, string> = {
  task: 'Describe a task',
  research: 'Research',
  product: 'Product: research, an approved brief, then the build',
  advanced: 'Advanced: explicit stages',
};

const MODES: readonly { id: Mode; label: string }[] = [
  { id: 'task', label: 'Task' },
  { id: 'research', label: 'Research' },
  { id: 'product', label: 'Product' },
  { id: 'advanced', label: 'Advanced' },
];

interface FormInput {
  mode: Mode;
  task: string;
  goal: string;
  market: string;
  geography: string;
  sourceLines: string;
  draftSpec: boolean;
  buildScope: boolean;
  kind: RunKind;
  stagesText: string;
  /** Where the sources come from: found by the agent, supplied, or both. */
  sourceMode: ResearchSourceMode;
  provider: SearchProvider;
  maxSources: string;
  timeframe: string;
  includeDomains: string;
  excludeDomains: string;
  /** False when Settings enables no search provider at all, so auto discovery cannot run. */
  searchAvailable: boolean;
}

type BuiltRun =
  | { ok: true; body: CreateRunBody; spec: string; mode: ProjectRun['mode'] }
  | { ok: false; error: string };

function issueText(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues
    .map((issue) => `${issue.path.map((part) => String(part)).join('.') || 'value'}: ${issue.message}`)
    .join('; ');
}

/**
 * One source per line: an optional category, then an https url. Returns the parsed sources, or the
 * first line it could not read, so a typo is named rather than dropped.
 */
export function parseSourceLines(
  text: string,
): { sources: { url: string; category: SourceCategory }[] } | { error: string } {
  const sources: { url: string; category: SourceCategory }[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') {
      continue;
    }
    const parts = line.split(/\s+/);
    const first = parts[0] ?? '';
    const category = SOURCE_CATEGORIES.find((known) => known === first.toLowerCase());
    const url = category === undefined ? first : (parts[1] ?? '');
    if (!/^https:\/\/\S+$/.test(url) || parts.length > (category === undefined ? 1 : 2)) {
      return {
        error: `Not a source line: “${line}” — write an https url, optionally after a category.`,
      };
    }
    sources.push({ url, category: category ?? 'market' });
  }
  return { sources };
}

/** One domain per line, trimmed and lowercased; blank lines are ignored. */
export function domainLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line !== '');
}

function finish(
  kind: RunKind,
  stages: unknown,
  spec: string,
  mode: ProjectRun['mode'],
): BuiltRun {
  const body = CreateRunBodySchema.safeParse({ kind, stages });
  if (!body.success) {
    return { ok: false, error: `Run body: ${issueText(body.error.issues)}` };
  }
  return { ok: true, body: body.data, spec, mode };
}

/** Turn the form into exactly the body the API enforces, or the first reason it cannot. */
function buildRun(input: FormInput): BuiltRun {
  if (input.mode === 'task') {
    const task = AgentTaskSchema.safeParse(input.task);
    if (!task.success) {
      return { ok: false, error: `Task: ${issueText(task.error.issues)}` };
    }
    return finish('build', agentPathStages(task.data), task.data, 'task');
  }
  if (input.mode === 'advanced') {
    let stages: unknown;
    try {
      stages = JSON.parse(input.stagesText) as unknown;
    } catch (error) {
      return { ok: false, error: `Stages must be valid JSON: ${errorMessage(error)}` };
    }
    return finish(input.kind, stages, input.stagesText.trim(), 'stages');
  }
  // `auto` needs no URL list: the agent finds the sources itself. `mixed` keeps the list as seeds.
  const parsedSources = input.sourceMode === 'auto' ? { sources: [] } : parseSourceLines(input.sourceLines);
  if ('error' in parsedSources) {
    return { ok: false, error: parsedSources.error };
  }
  if (input.sourceMode === 'supplied' && parsedSources.sources.length === 0) {
    return {
      ok: false,
      error: 'Use at least one source, or choose “Find sources automatically” so the agent searches for them.',
    };
  }
  if (input.sourceMode !== 'supplied' && !input.searchAvailable) {
    return {
      ok: false,
      error:
        'No search provider is enabled, so the agent cannot find sources. Enable DuckDuckGo (no key) or a search API key in Settings → Research sources.',
    };
  }
  const maxSources = Number.parseInt(input.maxSources.trim(), 10);
  const boundedMax = Number.isFinite(maxSources)
    ? Math.min(Math.max(maxSources, 1), RESEARCH_MAX_SOURCES)
    : undefined;
  const discovery: Record<string, unknown> = {
    mode: input.sourceMode,
    ...(boundedMax === undefined ? {} : { maxSources: boundedMax }),
    ...(input.timeframe.trim() === '' ? {} : { timeframe: input.timeframe.trim() }),
    ...(domainLines(input.includeDomains).length === 0
      ? {}
      : { includeDomains: domainLines(input.includeDomains) }),
    ...(domainLines(input.excludeDomains).length === 0
      ? {}
      : { excludeDomains: domainLines(input.excludeDomains) }),
    // A supplied-only run never searches, so no provider is recorded for it.
    ...(input.sourceMode === 'supplied' ? {} : { provider: input.provider }),
  };
  const request = ResearchRequestSchema.safeParse({
    goal: input.goal,
    market: input.market,
    sources: parsedSources.sources,
    discovery,
    ...(input.geography.trim() === ''
      ? {}
      : {
          geography: input.geography
            .split(',')
            .map((entry) => entry.trim())
            .filter((entry) => entry !== ''),
        }),
  });
  if (!request.success) {
    return { ok: false, error: `Research request: ${issueText(request.error.issues)}` };
  }
  const spec = JSON.stringify(request.data);
  if (input.mode === 'product') {
    return finish('product', productStages(request.data), spec, 'product');
  }
  const build = input.draftSpec && input.buildScope;
  return finish(
    build ? 'product' : 'research',
    build ? productStages(request.data) : researchStages(request.data, { draftSpec: input.draftSpec }),
    spec,
    build ? 'product' : 'research',
  );
}

function projectSelection(
  projects: readonly { id: string; status: string }[] | undefined,
  configured: string | null,
  requested: string | null,
): string | null {
  if (projects === undefined || projects.length === 0) {
    return null;
  }
  const known = (id: string | null): id is string =>
    id !== null && projects.some((project) => project.id === id);
  if (known(requested)) {
    return requested;
  }
  if (known(configured)) {
    return configured;
  }
  const active = projects.find((project) => project.status === 'active');
  return active?.id ?? projects[0]?.id ?? null;
}

/**
 * Four ways to start a run. **Task** is the agent path: the description becomes the plan → code → test →
 * review stages. **Research** reads the pages you name and scores what it finds. **Product** is research,
 * a brief you approve, and the build of exactly that brief. **Advanced** is a run as the engine takes it:
 * a kind and an explicit stage list. Every path validates with the schemas the API enforces, so a mistake
 * is named here before anything is sent. Budget, orchestration, model and checks come from Settings and
 * are shown, never asked for again.
 */
export function NewRun(): ReactElement {
  const navigate = useNavigate();
  const settings = useSettings();
  const secrets = useSecretsStatus();
  const projects = useProjects();
  const create = useCreateRun();
  const [searchParams] = useSearchParams();
  const requestedProject = searchParams.get('project');

  const [mode, setMode] = useState<Mode>('task');
  const [projectId, setProjectId] = useState('');
  const [task, setTask] = useState('');
  const [goal, setGoal] = useState('');
  const [market, setMarket] = useState('');
  const [geography, setGeography] = useState('');
  const [sourceLines, setSourceLines] = useState('');
  const [sourceMode, setSourceMode] = useState<ResearchSourceMode>('auto');
  const [provider, setProvider] = useState<SearchProvider>('auto');
  const [maxSources, setMaxSources] = useState('12');
  const [timeframe, setTimeframe] = useState('');
  const [includeDomains, setIncludeDomains] = useState('');
  const [excludeDomains, setExcludeDomains] = useState('');
  const [seeded, setSeeded] = useState(false);
  const [draftSpec, setDraftSpec] = useState(false);
  const [buildScope, setBuildScope] = useState(false);
  const [kind, setKind] = useState<RunKind>('build');
  const [stagesText, setStagesText] = useState(EXAMPLE_STAGES);
  const [problem, setProblem] = useState<string | null>(null);

  const initialProjectId = useMemo(
    () => projectSelection(projects.data, settings.data?.control.activeProjectId ?? null, requestedProject),
    [projects.data, settings.data?.control.activeProjectId, requestedProject],
  );

  useEffect(() => {
    if (projectId !== '' || initialProjectId === null) {
      return;
    }
    setProjectId(initialProjectId);
  }, [projectId, initialProjectId]);

  // "Re-run with these sources" from a run's Sources tab pre-fills this form without writing a run.
  useEffect(() => {
    const requestedMode = searchParams.get('mode');
    const requestedSources = searchParams.get('sources');
    if (requestedMode === 'research' || requestedMode === 'product') {
      setMode(requestedMode);
    }
    if (requestedSources !== null && requestedSources.trim() !== '') {
      setSourceMode('supplied');
      setSourceLines(requestedSources);
    }
  }, [searchParams]);

  /**
   * The research options default from Settings once, so the form shows what the worker will actually
   * use. Editing them afterwards is a property of this run only and never writes back to Settings.
   */
  const control = settings.data?.control;
  useEffect(() => {
    if (seeded || control === undefined) {
      return;
    }
    setProvider(control.searchProvider === 'none' ? 'auto' : control.searchProvider);
    setMaxSources(String(control.researchMaxSources));
    setTimeframe(control.researchTimeframe);
    setIncludeDomains(control.researchIncludeDomains.join('\n'));
    setExcludeDomains(control.researchExcludeDomains.join('\n'));
    if (control.searchProvider === 'none' || (!control.searchDuckduckgoEnabled && control.searchProvider === 'auto')) {
      // Nothing can search, so the form starts on the mode that still works.
      setSourceMode('supplied');
    }
    setSeeded(true);
  }, [seeded, control]);

  // The selected form provider decides: DuckDuckGo needs no key; a keyed provider needs its saved
  // key, or the configured DuckDuckGo fallback. `auto` is DuckDuckGo in the worker.
  const keyedProvider = provider === 'brave' || provider === 'tavily';
  const keyedUsable = keyedProvider && secrets.data?.searchApiKey === true;
  const duckduckgoUsable =
    control?.searchDuckduckgoEnabled === true &&
    (provider === 'auto' ||
      provider === 'duckduckgo' ||
      (keyedProvider && control.searchAllowFallback));
  const searchAvailable = control?.researchEnabled === true && (keyedUsable || duckduckgoUsable);

  const formInput: FormInput = {
    mode,
    task,
    goal,
    market,
    geography,
    sourceLines,
    draftSpec,
    buildScope,
    kind,
    stagesText,
    sourceMode,
    provider,
    maxSources,
    timeframe,
    includeDomains,
    excludeDomains,
    searchAvailable,
  };

  const draft = buildRun(formInput);

  const project = projects.data?.find((entry) => entry.id === projectId) ?? null;
  const researchOff = control !== undefined && !control.researchEnabled;
  const researchMode = mode === 'research' || mode === 'product';
  const stageKeys = draft.ok ? draft.body.stages.map((stage) => stage.key) : [];

  const switchMode = (next: Mode): void => {
    setMode(next);
    setProblem(null);
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (project === null) {
      setProblem('Choose a project before starting the run.');
      return;
    }
    const built = buildRun(formInput);
    if (!built.ok) {
      setProblem(built.error);
      return;
    }
    if (researchOff && researchMode) {
      setProblem('Research is disabled in Settings. Enable it before starting a research or product run.');
      return;
    }
    setProblem(null);
    create.mutate(
      { projectId: project.id, body: built.body, spec: built.spec, mode: built.mode },
      {
        onSuccess: (result) => {
          void navigate(`/runs/${encodeURIComponent(result.runId)}`);
        },
      },
    );
  };

  const actions = (
    <Button icon="arrow-left" onClick={() => void navigate('/runs')}>
      Runs
    </Button>
  );

  if (settings.isPending || projects.isPending) {
    return (
      <Page
        title="New run"
        description="A run is recorded first, then queued for a worker. It executes as you, the operator."
        actions={actions}
      >
        <Skeleton lines={6} label="Loading control settings" />
      </Page>
    );
  }

  if (settings.isError || settings.data === undefined) {
    return (
      <Page title="New run" actions={actions}>
        <ErrorState
          title="Settings could not be read"
          message={errorMessage(settings.error)}
          onRetry={() => {
            void settings.refetch();
          }}
        />
      </Page>
    );
  }

  if (projects.isError) {
    return (
      <Page title="New run" actions={actions}>
        <ErrorState
          title="Projects could not be read"
          message={errorMessage(projects.error)}
          onRetry={() => {
            void projects.refetch();
          }}
        />
      </Page>
    );
  }

  if (projects.data === undefined || projects.data.length === 0) {
    return (
      <Page
        title="New run"
        description="A run is recorded against a project."
        actions={actions}
      >
        <EmptyState
          icon="folder"
          title="No project to run in"
          body="Create a project first: a run needs a folder the app may write into, and it is recorded against that project."
          actions={
            <Button icon="plus" variant="primary" onClick={() => void navigate('/projects')}>
              Open Projects
            </Button>
          }
        />
      </Page>
    );
  }

  const loadedControl = settings.data.control;
  const checks = loadedControl.agentChecks.length;
  const acceptance = loadedControl.agentAcceptance?.length ?? 0;
  const modelLabel =
    loadedControl.model.family.trim() !== ''
      ? loadedControl.model.family
      : loadedControl.model.model;
  const reviewLabel =
    loadedControl.reviewModel.family.trim() !== ''
      ? loadedControl.reviewModel.family
      : loadedControl.reviewModel.model;

  return (
    <Page
      title="New run"
      description="A run is recorded first, then queued for a worker. It executes as you, the operator."
      actions={actions}
    >
      <div className="grid-2">
        <form className="card stack" onSubmit={submit}>
          <Tabs
            items={MODES.map((entry) => ({ id: entry.id, label: entry.label }))}
            value={mode}
            onChange={switchMode}
            label="How to start the run"
          />

          <Field label="Project" hint="The run is recorded against this project and writes under its folder.">
            {(props) => (
              <Select
                {...props}
                value={projectId}
                onChange={(event) => {
                  setProjectId(event.target.value);
                  setProblem(null);
                }}
              >
                <option value="" disabled>
                  Choose a project…
                </option>
                {projects.data?.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                    {entry.status === 'active' ? ' (active)' : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {project === null ? null : <p className="path-line">{shortPath(project.root, 96)}</p>}

          {mode === 'task' ? (
            <>
              <Field
                label="Task"
                hint="What the coder builds and the reviewer judges against. At least 10 characters."
              >
                {(props) => (
                  <Textarea
                    {...props}
                    rows={8}
                    value={task}
                    spellCheck={false}
                    placeholder={EXAMPLE_TASK}
                    onChange={(event) => setTask(event.target.value)}
                  />
                )}
              </Field>
              <p className="muted small">
                The coder plans and writes it, the tests run in the sandbox, and an independent reviewer
                judges the change. A run that cannot converge within its revisions asks you in Approvals.
              </p>
            </>
          ) : null}

          {mode === 'research' || mode === 'product' ? (
            <>
              <Field label="Goal" hint="What to find out; at least 5 characters.">
                {(props) => (
                  <Input
                    {...props}
                    value={goal}
                    placeholder="Find the biggest pains in small-business invoicing"
                    onChange={(event) => setGoal(event.target.value)}
                  />
                )}
              </Field>
              <div className="grid-2">
                <Field label="Market" hint="The market the research is about.">
                  {(props) => (
                    <Input
                      {...props}
                      value={market}
                      placeholder="invoicing software"
                      onChange={(event) => setMarket(event.target.value)}
                    />
                  )}
                </Field>
                <Field label="Geography" optional hint="Comma-separated; leave empty for none.">
                  {(props) => (
                    <Input
                      {...props}
                      value={geography}
                      placeholder="United Kingdom, Ireland"
                      onChange={(event) => setGeography(event.target.value)}
                    />
                  )}
                </Field>
              </div>
              <Field
                label="Where the sources come from"
                hint="Find sources: the agent plans its own queries and searches the web. Use my sources: read exactly the list you paste. Both: your list plus a search."
              >
                {(props) => (
                  <Select
                    {...props}
                    value={sourceMode}
                    onChange={(event) => {
                      setSourceMode(event.target.value as ResearchSourceMode);
                      setProblem(null);
                    }}
                  >
                    <option value="auto" disabled={!searchAvailable}>
                      Find sources automatically{searchAvailable ? '' : ' — no search provider enabled'}
                    </option>
                    <option value="supplied">Use my sources</option>
                    <option value="mixed" disabled={!searchAvailable}>
                      Both: my sources plus a search
                    </option>
                  </Select>
                )}
              </Field>

              {sourceMode === 'auto' || sourceMode === 'mixed' ? (
                <Field
                  label="Search provider"
                  hint="DuckDuckGo needs no key and works out of the box. Brave and Tavily need a key saved in Settings."
                >
                  {(props) => (
                    <Select
                      {...props}
                      value={provider}
                      onChange={(event) => setProvider(event.target.value as SearchProvider)}
                    >
                      <option value="auto">Auto — DuckDuckGo (no key)</option>
                      <option value="duckduckgo">DuckDuckGo (no key)</option>
                      <option value="brave">Brave Search API (key)</option>
                      <option value="tavily">Tavily (key)</option>
                    </Select>
                  )}
                </Field>
              ) : null}

              {sourceMode === 'auto' || sourceMode === 'mixed' ? (
                <InlineNote tone="info">
                  The agent will search the web (DuckDuckGo or your API provider) and read the pages it
                  chooses; search snippets are never evidence, only a quoted page is.
                </InlineNote>
              ) : null}

              {searchAvailable ? null : (
                <InlineNote tone="warn">
                  No search provider is enabled, so the agent cannot find its own sources. Enable
                  DuckDuckGo (no key) in <Link to="/settings">Settings → Research sources</Link>, or use
                  the source list.
                </InlineNote>
              )}

              {sourceMode === 'supplied' || sourceMode === 'mixed' ? (
                <Field
                  label={sourceMode === 'mixed' ? 'Extra sources' : 'Sources'}
                  hint={`One per line: an https url, optionally preceded by a category (${SOURCE_CATEGORIES.join(', ')}).`}
                >
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={6}
                      value={sourceLines}
                      spellCheck={false}
                      placeholder={EXAMPLE_SOURCES}
                      onChange={(event) => setSourceLines(event.target.value)}
                    />
                  )}
                </Field>
              ) : null}

              <details className="run-details">
                <summary>Research options</summary>
                <div className="stack">
                  <div className="grid-2">
                    <Field
                      label="Sources per run"
                      hint={`1 to ${String(RESEARCH_MAX_SOURCES)}; the worker enforces the same limit.`}
                    >
                      {(props) => (
                        <Input
                          {...props}
                          inputMode="numeric"
                          value={maxSources}
                          onChange={(event) => setMaxSources(event.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Timeframe" optional hint="Recency window such as 30d, 90d or 1y.">
                      {(props) => (
                        <Input
                          {...props}
                          value={timeframe}
                          placeholder="90d"
                          onChange={(event) => setTimeframe(event.target.value)}
                        />
                      )}
                    </Field>
                  </div>
                  {sourceMode === 'supplied' ? null : (
                    <div className="grid-2">
                      <Field label="Only these domains" optional hint="One domain per line.">
                        {(props) => (
                          <Textarea
                            {...props}
                            rows={3}
                            value={includeDomains}
                            spellCheck={false}
                            placeholder="example.com"
                            onChange={(event) => setIncludeDomains(event.target.value)}
                          />
                        )}
                      </Field>
                      <Field label="Never these domains" optional hint="One domain per line.">
                        {(props) => (
                          <Textarea
                            {...props}
                            rows={3}
                            value={excludeDomains}
                            spellCheck={false}
                            placeholder="spam.example"
                            onChange={(event) => setExcludeDomains(event.target.value)}
                          />
                        )}
                      </Field>
                    </div>
                  )}
                  <p className="muted small">
                    Each page is read only if its robots.txt allows it, and the extractor keeps a piece of
                    evidence only when it can quote the page word for word. A search that fails is
                    reported with the reason — never as an empty market.
                  </p>
                </div>
              </details>
              {mode === 'research' ? (
                <>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draftSpec}
                      onChange={(event) => setDraftSpec(event.target.checked)}
                    />
                    Draft a build specification from the top problem, for my approval
                  </label>
                  {draftSpec ? (
                    <>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={buildScope}
                          onChange={(event) => setBuildScope(event.target.checked)}
                        />
                        Then build it in this run, once I approve the brief
                      </label>
                      <p className="muted small">
                        A product run: after your approval the agent path plans, codes, tests and reviews
                        exactly the approved brief.
                      </p>
                    </>
                  ) : null}
                </>
              ) : (
                <InlineNote tone="info">
                  A product run always drafts a brief, waits in Approvals for your decision, and builds only
                  the brief you approved. A declined brief ends the run before anything is written.
                </InlineNote>
              )}
            </>
          ) : null}

          {mode === 'advanced' ? (
            <>
              <Field label="Kind" hint="The run kind the API records.">
                {(props) => (
                  <Select
                    {...props}
                    value={kind}
                    onChange={(event) => setKind(event.target.value as RunKind)}
                  >
                    {RUN_KINDS.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field
                label="Stages"
                hint="A JSON array of stage specs: key, action, resource, and optional params and retrySafe."
              >
                {(props) => (
                  <Textarea
                    {...props}
                    rows={10}
                    value={stagesText}
                    spellCheck={false}
                    onChange={(event) => setStagesText(event.target.value)}
                  />
                )}
              </Field>
            </>
          ) : null}

          {researchOff && researchMode ? (
            <InlineNote tone="warn">
              Research is disabled in Settings, so the worker will not execute a research or product run.
              Enable it there first.
            </InlineNote>
          ) : null}
          {problem !== null ? (
            <p className="error-text" role="alert">
              {problem}
            </p>
          ) : null}
          {create.isError ? (
            <ErrorState title="The run could not be created" message={errorMessage(create.error)} />
          ) : null}

          <div className="row">
            <Button
              type="submit"
              variant="primary"
              icon="play"
              loading={create.isPending}
              disabled={researchOff && researchMode}
            >
              Start run
            </Button>
            <span className="muted small">
              The local API and worker start first if they are stopped.
            </span>
          </div>
        </form>

        <Section
          title="Run configuration"
          description="Owned by Settings; shown here so the run reads the same before and after it starts."
          actions={
            <Button size="sm" variant="ghost" icon="settings" onClick={() => void navigate('/settings')}>
              Settings
            </Button>
          }
        >
          <KeyValue
            items={[
              {
                label: 'Project',
                value:
                  project === null ? (
                    <span className="muted">No project selected</span>
                  ) : (
                    <>
                      {project.name}
                      <div className="muted small">{shortPath(project.root, 64)}</div>
                    </>
                  ),
              },
              { label: 'Mode', value: MODE_LABEL[mode] },
              ...(researchMode
                ? [
                    {
                      label: 'Sources',
                      value:
                        sourceMode === 'auto'
                          ? `Found by the search (${provider})`
                          : sourceMode === 'mixed'
                            ? `Your list plus a search (${provider})`
                            : 'The list you supplied',
                    },
                    {
                      label: 'Source limit',
                      value: `${maxSources.trim() === '' ? 'default' : maxSources.trim()} per run${timeframe.trim() === '' ? '' : ` · ${timeframe.trim()}`}`,
                    },
                  ]
                : []),
              {
                label: 'Budget',
                value:
                  loadedControl.runBudgetUsd === null ? (
                    <span className="muted">No per-run budget</span>
                  ) : (
                    `${fmtUsd(loadedControl.runBudgetUsd)} per run`
                  ),
              },
              { label: 'Orchestration', value: loadedControl.orchestration },
              {
                label: 'Model family',
                value: modelLabel.trim() === '' ? <span className="muted">not configured</span> : modelLabel,
              },
              {
                label: 'Review model',
                value: reviewLabel.trim() === '' ? <span className="muted">same as the model</span> : reviewLabel,
              },
              {
                label: 'Checks',
                value: `${String(checks)} command(s)${acceptance > 0 ? ` + ${String(acceptance)} acceptance` : ''}`,
              },
              {
                label: 'Stages',
                value:
                  stageKeys.length === 0 ? (
                    <span className="muted">The stage keys appear once the form is valid.</span>
                  ) : (
                    <span className="row">
                      {stageKeys.map((key) => (
                        <Chip key={key} tone="neutral">
                          {key}
                        </Chip>
                      ))}
                    </span>
                  ),
              },
            ]}
          />
          <div className="stack">
            <p className="muted small">
              {draft.ok
                ? `${String(stageKeys.length)} stage(s) will be sent to the API.`
                : 'Nothing is sent until the form is valid and you start the run.'}
            </p>
            <p className="muted small">
              Budget, orchestration, model and checks are not repeated here as inputs: change them in{' '}
              <Link to="/settings">Settings</Link> and they apply to the next run.
            </p>
          </div>
        </Section>
      </div>
    </Page>
  );
}
