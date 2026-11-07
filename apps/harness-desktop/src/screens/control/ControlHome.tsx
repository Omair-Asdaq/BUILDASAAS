import { useMemo } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import type { Run } from '@buildasaas/contracts';

import { Icon } from '../../components/icons.js';
import type { IconName } from '../../components/icons.js';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  InlineNote,
  KeyValue,
  Page,
  Section,
  Skeleton,
  Stat,
  useToast,
} from '../../components/ui.js';
import { classifyCriticality, summarizeUsage } from '../../control/telemetry.js';
import {
  useAlerts,
  useControlRuns,
  usePendingApprovals,
  useProjects,
  useRunApprovals,
  useRunArtifacts,
  useRunEvents,
  useSecretsStatus,
  useServiceActions,
  useServiceStatus,
} from '../../control/hooks.js';
import { fmtDate, fmtNumber, fmtUsd, plural, shortPath } from '../../format.js';
import { useSettings } from '../../hooks.js';
import type { Project, SecretsStatus, ServiceStatus } from '../../../shared/ipc.js';
import {
  CriticalityChip,
  PathText,
  RunStatusChip,
  errorMessage,
  fmtTimestamp,
} from './shared.js';

function serviceLabel(phase: ServiceStatus['api']): string {
  switch (phase) {
    case 'stopped':
      return 'Stopped';
    case 'starting':
      return 'Starting';
    case 'running':
      return 'Running';
    case 'error':
      return 'Error';
  }
}

function dockerLabel(phase: ServiceStatus['docker']): string {
  switch (phase) {
    case 'available':
      return 'Available';
    case 'missing':
      return 'Missing';
    case 'error':
      return 'Error';
    case 'unknown':
      return 'Unknown';
  }
}

/** A key is stored for the configured provider either under its own name or under the generic model slot. */
function hasModelKey(provider: string, secrets: SecretsStatus): boolean {
  switch (provider.toLowerCase()) {
    case 'openai':
      return secrets.openaiApiKey || secrets.modelApiKey;
    case 'anthropic':
      return secrets.anthropicApiKey || secrets.modelApiKey;
    case 'google':
    case 'gemini':
      return secrets.googleApiKey || secrets.modelApiKey;
    default:
      return secrets.modelApiKey;
  }
}

function newestRun(runs: readonly Run[]): Run | null {
  const [head] = [...runs].sort((left, right) => (left.requestedAt < right.requestedAt ? 1 : -1));
  return head ?? null;
}

function projectForRun(run: Run | null, projects: readonly Project[] | undefined): Project | null {
  if (run === null || run.productId === null || projects === undefined) {
    return null;
  }
  return projects.find((project) => project.id === run.productId) ?? null;
}

function HealthCard({
  icon,
  label,
  value,
  note,
  chip,
}: {
  icon: IconName;
  label: string;
  value: string;
  note: string;
  chip: ReactNode;
}): ReactElement {
  return (
    <Card className="health-card">
      <div className="health-icon">
        <Icon name={icon} size={18} />
      </div>
      <div>
        <div className="health-label">{label}</div>
        <strong>{value}</strong>
        <div className="muted small">{note}</div>
      </div>
      {chip}
    </Card>
  );
}

/**
 * The operator's starting point: are the services up, is a model configured, which project is active,
 * and what did the latest run spend. Every figure comes from a live source (the service status stream,
 * the query cache, or a run's own events); nothing here is estimated.
 */
export function ControlHome(): ReactElement {
  const navigate = useNavigate();
  const { notify } = useToast();
  const settings = useSettings();
  const services = useServiceStatus();
  const actions = useServiceActions();
  const secrets = useSecretsStatus();
  const projects = useProjects();
  const runs = useControlRuns();
  const approvals = usePendingApprovals();
  const alerts = useAlerts(true);

  const control = settings.data?.control;
  const activeProject = useMemo(() => {
    if (projects.data === undefined) {
      return null;
    }
    const marked = projects.data.find((project) => project.status === 'active');
    if (marked !== undefined) {
      return marked;
    }
    const configured = control?.activeProjectId ?? null;
    return configured === null
      ? null
      : (projects.data.find((project) => project.id === configured) ?? null);
  }, [projects.data, control?.activeProjectId]);

  const lastRunId = activeProject?.lastRunId ?? null;
  const latest = useMemo(() => {
    if (runs.data === undefined || runs.data.length === 0) {
      return null;
    }
    const own =
      lastRunId === null ? undefined : runs.data.find((run) => run.runId === lastRunId);
    return own ?? newestRun(runs.data);
  }, [runs.data, lastRunId]);

  const latestProject = useMemo(() => projectForRun(latest, projects.data), [latest, projects.data]);
  const latestEvents = useRunEvents(latest?.runId ?? null);
  const latestApprovals = useRunApprovals(latest?.runId ?? null);
  const latestArtifacts = useRunArtifacts(latestProject?.id ?? null, latest?.runId ?? null);

  const usage = useMemo(() => summarizeUsage(latestEvents.data ?? []), [latestEvents.data]);
  const criticality = useMemo(
    () =>
      latestArtifacts.data === undefined
        ? null
        : classifyCriticality(latestArtifacts.data, latestApprovals.data ?? []),
    [latestArtifacts.data, latestApprovals.data],
  );

  const model = control?.model;
  const modelMissing =
    settings.data !== undefined &&
    (model === undefined ||
      model.model.trim() === '' ||
      model.baseUrl.trim() === '' ||
      model.family.trim() === '');
  const keyMissing =
    settings.data !== undefined &&
    secrets.data !== undefined &&
    model !== undefined &&
    !hasModelKey(model.provider, secrets.data);
  const review = control?.reviewModel;
  const reviewMissing =
    settings.data !== undefined && secrets.data !== undefined && control !== undefined &&
    (review === undefined ||
      review.baseUrl.trim() === '' ||
      review.model.trim() === '' ||
      review.family.trim() === '' ||
      review.family === model?.family ||
      !(secrets.data.reviewModelApiKey || hasModelKey(review.provider, secrets.data)));
  const servicesDown =
    services !== null && (services.api !== 'running' || services.worker !== 'running');
  const setupNeeded =
    servicesDown || modelMissing || keyMissing || reviewMissing || services?.docker === 'missing';
  const serviceDetail = services?.detail ?? null;

  const startServices = async (): Promise<void> => {
    try {
      const status = await actions.start.mutateAsync();
      notify({
        title: status.api === 'running' ? 'Services started' : 'Services did not start',
        message:
          status.detail ??
          (status.api === 'running'
            ? `The API is answering at ${status.apiUrl}.`
            : 'The API is not running yet.'),
        tone: status.api === 'running' ? 'ok' : 'warn',
      });
    } catch (error) {
      notify({ title: 'Could not start the services', message: errorMessage(error), tone: 'danger' });
    }
  };

  const restartWorker = async (): Promise<void> => {
    try {
      const status = await actions.restartWorker.mutateAsync();
      // restartWorker rejects on a failure; a resolved call is the only success.
      notify({
        title: 'Worker restarted',
        message: status.detail ?? 'The worker is ready to take jobs.',
        tone: status.worker === 'running' ? 'ok' : 'warn',
      });
    } catch (error) {
      notify({ title: 'Could not restart the worker', message: errorMessage(error), tone: 'danger' });
    }
  };

  const refresh = (): void => {
    void projects.refetch();
    void runs.refetch();
    void approvals.refetch();
    void alerts.refetch();
    void secrets.refetch();
    void latestEvents.refetch();
    void latestApprovals.refetch();
    void latestArtifacts.refetch();
  };

  return (
    <Page
      title="Overview"
      description="Service health, the active project, and what the latest run spent — all read from the local control plane."
      actions={
        <>
        <Button variant="primary" icon="plus" disabled={activeProject === null} onClick={() => void navigate(`/runs/new?project=${encodeURIComponent(activeProject?.id ?? '')}`)}>
          New run
        </Button>
        <Button icon="refresh" onClick={refresh}>
          Refresh
        </Button>
        </>
      }
    >
      <div className="health-grid">
        <HealthCard
          icon="activity"
          label="API"
          value={services === null ? 'Checking…' : serviceLabel(services.api)}
          note={services === null ? 'Reading the local service status' : services.apiUrl}
          chip={
            <Chip
              tone={
                services === null
                  ? 'neutral'
                  : services.api === 'running' && services.apiHealthy
                    ? 'ok'
                    : services.api === 'running'
                      ? 'warn'
                      : 'danger'
              }
              icon={services?.api === 'running' && services.apiHealthy ? 'check' : 'alert'}
            >
              {services === null
                ? 'checking'
                : services.api === 'running' && services.apiHealthy
                  ? 'healthy'
                  : services.api === 'running'
                    ? 'unreachable'
                    : 'not running'}
            </Chip>
          }
        />
        <HealthCard
          icon="layers"
          label="Worker"
          value={services === null ? 'Checking…' : serviceLabel(services.worker)}
          note={
            services === null
              ? 'Reading the local service status'
              : services.workerReady
                ? 'The worker has reported ready'
                : 'The worker has not reported ready yet'
          }
          chip={
            <Chip
              tone={services === null ? 'neutral' : services.worker === 'running' ? (services.workerReady ? 'ok' : 'warn') : 'danger'}
              icon={services?.worker === 'running' ? 'check' : 'alert'}
            >
              {services === null ? 'checking' : services.worker === 'running' ? (services.workerReady ? 'ready' : 'starting') : 'not running'}
            </Chip>
          }
        />
        <HealthCard
          icon="database"
          label="Docker"
          value={services === null ? 'Checking…' : dockerLabel(services.docker)}
          note={services === null ? 'Reading the local service status' : services.docker === 'available' ? 'Local database, queue and sandbox containers' : control?.manageServices === false ? 'Using your database and Redis services' : 'Start Docker Desktop to run local containers'}
          chip={
            <Chip
              tone={services === null ? 'neutral' : services.docker === 'available' ? 'ok' : services.docker === 'unknown' ? 'neutral' : 'danger'}
              icon={services?.docker === 'available' ? 'check' : 'info'}
            >
              {services === null ? 'checking' : services.docker}
            </Chip>
          }
        />
        <HealthCard
          icon="folder"
          label="Active project"
          value={
            projects.isError
              ? 'Unavailable'
              : (activeProject?.name ?? (projects.isPending ? 'Checking…' : 'None'))
          }
          note={
            projects.isError
              ? 'The project list could not be read'
              : activeProject === null
                ? 'Choose a project before starting a run'
                : shortPath(activeProject.root, 46)
          }
          chip={
            <Chip
              tone={projects.isError ? 'danger' : activeProject === null ? 'warn' : 'ok'}
              icon={projects.isError || activeProject === null ? 'alert' : 'check'}
            >
              {projects.isError ? 'unknown' : activeProject === null ? 'none' : activeProject.status}
            </Chip>
          }
        />
        <HealthCard
          icon="shield"
          label="Pending approvals"
          value={
            approvals.isError
              ? 'Unavailable'
              : approvals.data === undefined
                ? 'Checking…'
                : fmtNumber(approvals.data.length)
          }
          note={
            approvals.isError
              ? 'The approval inbox could not be read'
              : approvals.data === undefined
                ? 'Reading the approval inbox'
                : approvals.data.length === 0
                  ? 'Nothing is waiting for a decision'
                  : 'A run is waiting for a human'
          }
          chip={
            <Chip
              tone={
                approvals.isError
                  ? 'danger'
                  : approvals.data === undefined
                    ? 'neutral'
                    : approvals.data.length > 0
                      ? 'warn'
                      : 'ok'
              }
              icon={approvals.isError || approvals.data === undefined ? 'info' : approvals.data.length > 0 ? 'alert' : 'check'}
            >
              {approvals.isError
                ? 'unknown'
                : approvals.data === undefined
                  ? 'checking'
                  : approvals.data.length > 0
                    ? 'action needed'
                    : 'clear'}
            </Chip>
          }
        />
        <HealthCard
          icon="alert"
          label="Unclaimed alerts"
          value={
            alerts.isError ? 'Unavailable' : alerts.data === undefined ? 'Checking…' : fmtNumber(alerts.data.length)
          }
          note={
            alerts.isError
              ? 'The alert queue could not be read'
              : alerts.data === undefined
                ? 'Reading the alert queue'
                : alerts.data.length === 0
                  ? 'Every alert has been claimed'
                  : `Newest at ${fmtTimestamp(alerts.data[0]?.at)}`
          }
          chip={
            <Chip
              tone={
                alerts.isError
                  ? 'danger'
                  : alerts.data === undefined
                    ? 'neutral'
                    : alerts.data.length > 0
                      ? 'danger'
                      : 'ok'
              }
              icon={alerts.isError || alerts.data === undefined ? 'info' : alerts.data.length > 0 ? 'alert' : 'check'}
            >
              {alerts.isError
                ? 'unknown'
                : alerts.data === undefined
                  ? 'checking'
                  : alerts.data.length > 0
                    ? 'unclaimed'
                    : 'clear'}
            </Chip>
          }
        />
      </div>

      {setupNeeded ? (
        <Section
          title="Finish setting up the control plane"
          description="The services and the model are owned by Settings; a run cannot execute until both are ready."
        >
          <div className="stack">
            <ul className="setup-list" aria-label="Setup items">
              {services !== null && services.docker === 'missing' ? (
                <li className="setup-item">
                  <span className="dot danger" aria-hidden="true" />
                  <span>Docker is not available. Install or start Docker Desktop.</span>
                </li>
              ) : null}
              {services !== null && services.api !== 'running' ? (
                <li className="setup-item">
                  <span className="dot warn" aria-hidden="true" />
                  <span>The local API is {serviceLabel(services.api).toLowerCase()}.</span>
                </li>
              ) : null}
              {services !== null && services.worker !== 'running' ? (
                <li className="setup-item">
                  <span className="dot warn" aria-hidden="true" />
                  <span>The local worker is {serviceLabel(services.worker).toLowerCase()}.</span>
                </li>
              ) : null}
              {modelMissing ? (
                <li className="setup-item">
                  <span className="dot warn" aria-hidden="true" />
                  <span>No model is configured. Set the provider and model in Settings.</span>
                </li>
              ) : null}
              {keyMissing && model !== undefined ? (
                <li className="setup-item">
                  <span className="dot warn" aria-hidden="true" />
                  <span>No API key is stored for the {model.provider} provider. Add it in Settings.</span>
                </li>
              ) : null}
              {reviewMissing ? (
                <li className="setup-item">
                  <span className="dot warn" aria-hidden="true" />
                  <span>Add an independent reviewer route: a key, base URL, model and a declared family different from the coder's. The worker will not execute a run without it.</span>
                </li>
              ) : null}
            </ul>
            {serviceDetail !== null ? <p className="muted small">{serviceDetail}</p> : null}
            <div className="row">
              <Button
                icon="play"
                variant="primary"
                loading={actions.start.isPending}
                disabled={services?.api === 'starting' || services?.worker === 'starting'}
                onClick={() => void startServices()}
              >
                Start services
              </Button>
              {services?.docker !== 'available' && control?.manageServices !== false ? (
                <Button
                  icon="database"
                  loading={actions.startDocker.isPending}
                  onClick={() => {
                    actions.startDocker.mutate(undefined, {
                      onSuccess: () => notify({ title: 'Docker engine is running', tone: 'ok' }),
                      onError: (error) =>
                        notify({ title: 'Docker did not start', message: errorMessage(error), tone: 'danger' }),
                    });
                  }}
                >
                  Start Docker Desktop
                </Button>
              ) : null}
              {services?.api === 'running' && services.worker !== 'running' ? (
                <Button
                  icon="refresh"
                  loading={actions.restartWorker.isPending}
                  onClick={() => void restartWorker()}
                >
                  Restart worker
                </Button>
              ) : null}
              <Link to="/settings" className="btn">
                <Icon name="settings" size={16} />
                Open settings
              </Link>
            </div>
            {actions.start.isError ? (
              <ErrorState
                title="Starting the services failed"
                message={errorMessage(actions.start.error)}
                onRetry={() => void startServices()}
              />
            ) : null}
          </div>
        </Section>
      ) : null}

      <div className="grid-2">
        <Section
          title="Active project"
          description="Runs are recorded against one project at a time."
          actions={
            <Button size="sm" variant="ghost" icon="folder" onClick={() => void navigate('/projects')}>
              Projects
            </Button>
          }
        >
          {projects.isPending ? (
            <Skeleton lines={3} label="Loading projects" />
          ) : projects.isError ? (
            <ErrorState
              title="Projects could not be read"
              message={errorMessage(projects.error)}
              onRetry={() => {
                void projects.refetch();
              }}
            />
          ) : activeProject === null ? (
            <EmptyState
              icon="folder"
              title="No active project"
              body="Create a project or mark one active. A run needs a folder that the app may write into."
              actions={
                <Button icon="plus" variant="primary" onClick={() => void navigate('/projects')}>
                  Open Projects
                </Button>
              }
            />
          ) : (
            <>
              <KeyValue
                items={[
                  { label: 'Name', value: activeProject.name },
                  { label: 'Root', value: <PathText path={activeProject.root} max={46} /> },
                  {
                    label: 'Status',
                    value: (
                      <Chip tone={activeProject.status === 'active' ? 'ok' : 'neutral'}>
                        {activeProject.status}
                      </Chip>
                    ),
                  },
                  { label: 'Git', value: activeProject.gitInitialized ? 'initialised' : 'not initialised' },
                  {
                    label: 'Last run',
                    value:
                      activeProject.lastRunId === null ? (
                        <span className="muted">none</span>
                      ) : (
                        <Link className="mono" to={`/runs/${encodeURIComponent(activeProject.lastRunId)}`}>
                          {activeProject.lastRunId}
                        </Link>
                      ),
                  },
                ]}
              />
              <p className="muted small">
                Created {fmtTimestamp(activeProject.createdAt)} · updated {fmtTimestamp(activeProject.updatedAt)}
              </p>
            </>
          )}
        </Section>

        <Section
          title="Latest run"
          description={
            latest === null
              ? 'Runs appear here once one is created.'
              : `${latest.runId} · requested ${fmtDate(latest.requestedAt)}`
          }
          actions={
            latest === null ? undefined : (
              <Button size="sm" variant="ghost" onClick={() => void navigate(`/runs/${encodeURIComponent(latest.runId)}`)}>
                Open run
              </Button>
            )
          }
        >
          {runs.isPending ? (
            <Skeleton lines={4} label="Loading runs" />
          ) : runs.isError ? (
            <ErrorState
              title="Runs could not be read"
              message={errorMessage(runs.error)}
              onRetry={() => {
                void runs.refetch();
              }}
            />
          ) : latest === null ? (
            <EmptyState
              icon="play"
              title="No runs yet"
              body="Start a run to see its state, model spend and criticality here."
              actions={
                <Button icon="play" variant="primary" onClick={() => void navigate('/runs/new')}>
                  New run
                </Button>
              }
            />
          ) : (
            <div className="stack">
              <KeyValue
                items={[
                  { label: 'Status', value: <RunStatusChip status={latest.status} /> },
                  { label: 'Kind', value: latest.kind },
                  {
                    label: 'Project',
                    value:
                      latestProject === null ? (
                        <span className="mono small">{latest.productId ?? '—'}</span>
                      ) : (
                        <Link to="/projects">{latestProject.name}</Link>
                      ),
                  },
                  { label: 'Started', value: fmtTimestamp(latest.startedAt) },
                  { label: 'Finished', value: fmtTimestamp(latest.finishedAt) },
                  {
                    label: 'Reason',
                    value: latest.reason ?? <span className="muted">—</span>,
                  },
                ]}
              />

              <div>
                <h3>Model usage</h3>
                {latestEvents.isPending ? (
                  <Skeleton lines={2} label="Loading model usage" />
                ) : latestEvents.isError ? (
                  <InlineNote tone="danger">
                    The run&rsquo;s events could not be read: {errorMessage(latestEvents.error)}
                  </InlineNote>
                ) : usage === null ? (
                  <p className="muted small">No model calls recorded for this run yet.</p>
                ) : (
                  <>
                    <div className="stat-grid">
                      <Stat label="Spend" value={fmtUsd(usage.costUsd)} note="measured, not modelled" tone="info" icon="database" />
                      <Stat
                        label="Calls"
                        value={fmtNumber(usage.calls)}
                        note={
                          usage.unknownCalls === 0
                            ? 'every call reported a cost'
                            : `${plural(usage.unknownCalls, 'call')} with no reported cost`
                        }
                        icon="activity"
                      />
                      <Stat label="Tokens in" value={fmtNumber(usage.tokensIn)} note={`${fmtNumber(usage.cachedTokensIn)} cached`} icon="code" />
                      <Stat label="Tokens out" value={fmtNumber(usage.tokensOut)} note="output tokens" icon="code" />
                    </div>
                    {usage.unknownCalls > 0 ? (
                      <p className="muted small">
                        {plural(usage.unknownCalls, 'call')} reported no cost, so the total above leaves{' '}
                        {usage.unknownCalls === 1 ? 'it' : 'them'} out.
                      </p>
                    ) : null}
                  </>
                )}
              </div>

              <div>
                <h3>Criticality</h3>
                {latestProject === null ? (
                  <p className="muted small">
                    Not assessed here: this run is not attached to a registered local project, so its
                    artifacts cannot be read.
                  </p>
                ) : latestArtifacts.isPending || latestApprovals.isPending ? (
                  <Skeleton lines={1} label="Assessing criticality" />
                ) : latestArtifacts.isError ? (
                  <p className="muted small">
                    Artifact-level checks are unavailable: {errorMessage(latestArtifacts.error)}
                  </p>
                ) : criticality === null ? (
                  <p className="muted small">No criticality could be derived from this run yet.</p>
                ) : (
                  <div className="stack">
                    <div className="row">
                      <CriticalityChip criticality={criticality} />
                      <Link to={`/runs/${encodeURIComponent(latest.runId)}`}>See the reasons</Link>
                    </div>
                    {criticality.reasons.length === 0 ? (
                      <p className="muted small">No specific reason was raised.</p>
                    ) : (
                      <ul>
                        {criticality.reasons.slice(0, 3).map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </Section>
      </div>

      <Section title="Quick actions" description="The screens this control plane is built around.">
        <div className="quick-grid">
          <Button icon="play" variant="primary" onClick={() => void navigate('/runs/new')}>
            New run
          </Button>
          <Button icon="folder" onClick={() => void navigate('/projects')}>
            Projects
          </Button>
          <Button icon="shield" onClick={() => void navigate('/approvals')}>
            Approvals
          </Button>
          <Button icon="book" onClick={() => void navigate('/reference')}>
            Reference
          </Button>
          <Button icon="layers" onClick={() => void navigate('/orchestrator')}>
            Orchestrator
          </Button>
        </div>
      </Section>
    </Page>
  );
}
