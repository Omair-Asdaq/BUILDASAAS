import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';

import { useClient } from '../api/context';
import { ErrorNote, Pill, Progress, Stepper, StatusPill, ago } from '../components';
import { PHASES, phaseFraction, phaseProgress, recentActivity } from '../pipeline';
import type { PhaseProgress } from '../pipeline';
import { formatUsd, summarizeUsage } from '../usage';

/** A run's timeline, for the pipeline card. One run at a time, like the mockup. */
function PipelineCard(): ReactElement {
  const client = useClient();
  const runs = useQuery({ queryKey: ['runs', 'all'], queryFn: () => client.listRuns({}) });
  const newest = runs.data?.[0];
  const events = useQuery({
    queryKey: ['run', newest?.runId ?? '', 'events'],
    queryFn: () => client.runEvents(newest?.runId ?? ''),
    enabled: newest !== undefined,
  });

  if (runs.isError) {
    return (
      <section className="card">
        <h2>Build pipeline</h2>
        <ErrorNote error={runs.error} />
      </section>
    );
  }
  if (runs.isPending) {
    return (
      <section className="card">
        <h2>Build pipeline</h2>
        <p className="muted">Loading…</p>
      </section>
    );
  }
  if (newest === undefined) {
    return (
      <section className="card">
        <h2>Build pipeline</h2>
        <p className="muted">No run has been recorded yet. Start one from New Build.</p>
      </section>
    );
  }

  const progress: PhaseProgress[] =
    events.data === undefined
      ? PHASES.map((phase) => ({
          phase,
          state: 'pending' as const,
          stages: [] as string[],
          label: 'Pending',
        }))
      : phaseProgress(events.data, newest.status);
  const fraction = events.data === undefined ? 0 : phaseFraction(progress);

  return (
    <section className="card" aria-label="build pipeline">
      <div className="card-head">
        <h2>Build pipeline</h2>
        <Link className="mono" to={`/runs/${encodeURIComponent(newest.runId)}`}>
          {newest.runId}
        </Link>
      </div>
      <Stepper progress={progress} />
      <div style={{ marginTop: 22 }}>
        <Progress fraction={fraction} />
      </div>
      <p className="muted" style={{ marginBottom: 0, marginTop: 12, fontSize: 12 }}>
        {newest.status} · {events.data === undefined ? 'timeline loading' : `${String(events.data.length)} events recorded`}
      </p>
    </section>
  );
}

/** The measured aggregate, as the mockup's *System health* card. */
function HealthCard(): ReactElement {
  const client = useClient();
  const health = useQuery({ queryKey: ['system', 'health'], queryFn: () => client.systemHealth() });
  if (health.isError) {
    return (
      <section className="card">
        <h2>System health</h2>
        <ErrorNote error={health.error} />
      </section>
    );
  }
  if (health.data === undefined) {
    return (
      <section className="card">
        <h2>System health</h2>
        <p className="muted">Checking…</p>
      </section>
    );
  }
  const data = health.data;
  const checks = [
    { name: 'API', ok: true },
    { name: 'Database', ok: data.database.ok },
    { name: 'Queue', ok: data.queue === null ? null : data.queue.failed === 0 },
    { name: 'Kill switch', ok: data.killSwitches.global === null },
  ];
  return (
    <section className="card" aria-label="system health">
      <div className="card-head">
        <h2>System health</h2>
        <Pill tone={data.ok ? 'ok' : 'danger'}>{data.ok ? 'All operational' : 'Needs attention'}</Pill>
      </div>
      <div className="row" style={{ gap: 18 }}>
        {checks.map((check) => (
          <span key={check.name} className={`check-line${check.ok === false ? ' off' : ''}`}>
            <span className="marker">{check.ok === null ? '·' : check.ok ? '●' : '○'}</span>
            {check.name}
          </span>
        ))}
      </div>
      <p className="muted" style={{ marginBottom: 0, marginTop: 16, fontSize: 12 }}>
        {data.alerts.unacked} unacknowledged alert{data.alerts.unacked === 1 ? '' : 's'} ·{' '}
        {data.queue === null
          ? 'no queue configured'
          : `${String(data.queue.waiting)} waiting, ${String(data.queue.active)} active`}
      </p>
    </section>
  );
}

/** Recent runs grouped by product, as the mockup's *Recent projects*. */
function RecentProjects(): ReactElement {
  const client = useClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => client.projects() });
  if (projects.isError) {
    return (
      <section className="card">
        <h2>Recent projects</h2>
        <ErrorNote error={projects.error} />
      </section>
    );
  }
  const rows = (projects.data ?? []).slice(0, 4);
  return (
    <section className="card" aria-label="recent projects">
      <div className="card-head">
        <h2>Recent projects</h2>
        <Link to="/projects">All projects →</Link>
      </div>
      {projects.isPending ? (
        <p className="muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="muted">
          No runs carry a product id yet. A run started with a project name is grouped here.
        </p>
      ) : (
        <ul className="plain-list">
          {rows.map((project) => (
            <li key={project.productId ?? '__none__'}>
              <Link to={`/runs/${encodeURIComponent(project.latestRunId)}`}>
                {project.productId ?? 'Runs with no product'}
              </Link>
              <span className="row" style={{ gap: 12 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  {ago(project.lastActivityAt)}
                </span>
                <StatusPill status={project.latestStatus} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Recent activity across the newest runs. The events are read per run because that is the route the
 * API exposes; three runs is enough to fill the card and keeps the page to a handful of requests.
 */
function ActivityCard(): ReactElement {
  const client = useClient();
  const runs = useQuery({ queryKey: ['runs', 'all'], queryFn: () => client.listRuns({}) });
  const ids = (runs.data ?? []).slice(0, 3).map((run) => run.runId);
  const newest = useQuery({
    queryKey: ['home', 'activity', ids.join(',')],
    queryFn: async () => {
      const timelines = await Promise.all(ids.map((runId) => client.runEvents(runId)));
      return timelines.flat();
    },
    enabled: ids.length > 0,
  });

  const lines = recentActivity(newest.data ?? [], 5);
  const spend = summarizeUsage(newest.data ?? []);

  return (
    <section className="card" aria-label="recent activity">
      <div className="card-head">
        <h2>Recent activity</h2>
        {spend === null ? null : (
          <span className="muted" style={{ fontSize: 12 }}>
            {formatUsd(spend.costUsd)} across {spend.calls} call{spend.calls === 1 ? '' : 's'}
          </span>
        )}
      </div>
      {newest.isError ? <ErrorNote error={newest.error} /> : null}
      {runs.isPending ? (
        <p className="muted">Loading…</p>
      ) : lines.length === 0 ? (
        <p className="muted">Nothing has happened yet.</p>
      ) : (
        <ul className="activity">
          {lines.map((line) => (
            <li key={line.seq}>
              <span className={line.tone === 'warn' ? 'error' : undefined}>{line.text}</span>
              <span className="when">{ago(line.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function HomePage(): ReactElement {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Welcome to BUILDASAAS</h1>
          <p>Turn your idea into production-ready software, with visibility and control at every stage.</p>
        </div>
        <div className="page-head-actions">
          <span className="search-pill" aria-hidden="true">
            ⌕ Search projects, runs, knowledge…
          </span>
        </div>
      </div>

      <section className="hero">
        <span className="mark" aria-hidden="true">
          ⬡
        </span>
        <h1>From idea to deployed product.</h1>
        <p>Research, plan, build, verify and deploy from one workspace.</p>
        <Link className="btn primary" to="/runs/new">
          ＋ Start New Build
        </Link>
      </section>

      <div className="home-grid">
        <RecentProjects />
        <PipelineCard />
      </div>
      <div className="home-grid">
        <HealthCard />
        <ActivityCard />
      </div>
    </>
  );
}
