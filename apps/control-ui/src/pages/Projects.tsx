import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';

import type { ProjectSummary } from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ErrorNote, Pill, StatusPill, ago } from '../components';
import { formatUsd } from '../usage';

/** The mockup's summary line: how many, how many still working, how many finished. */
function Counts({ projects }: { projects: readonly ProjectSummary[] }): ReactElement {
  const active = projects.filter(
    (project) => project.latestStatus === 'pending' || project.latestStatus === 'running',
  ).length;
  const finished = projects.filter((project) => project.latestStatus === 'succeeded').length;
  const noun = projects.length === 1 ? 'project' : 'projects';
  return (
    <p>
      {projects.length} {noun} · {active} active · {finished} completed
    </p>
  );
}

/**
 * The projects list. A project is **derived**: there is no project record, so a row is the runs that
 * share a `productId`. Everything shown is a fact about those runs — the newest one's status, when it
 * last moved, and what the runs recorded in spend (an em dash when nothing was recorded, never $0.00).
 */
export function ProjectsPage(): ReactElement {
  const client = useClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => client.projects() });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Your projects</h1>
          <p>Find every build, check its status, and return to work.</p>
        </div>
        <div className="page-head-actions">
          <Link className="btn primary" to="/runs/new">
            ＋ New project
          </Link>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2 style={{ marginBottom: 4 }}>All projects</h2>
            {projects.data === undefined ? (
              <p className="muted">{projects.isPending ? 'Loading…' : '—'}</p>
            ) : (
              <span className="muted" style={{ fontSize: 12 }}>
                <Counts projects={projects.data} />
              </span>
            )}
          </div>
        </div>

        {projects.isError ? <ErrorNote error={projects.error} /> : null}
        {projects.isPending ? (
          <p className="muted">Loading…</p>
        ) : (projects.data ?? []).length === 0 ? (
          <div className="empty">
            <p>No runs have been recorded yet.</p>
            <Link className="btn primary" to="/runs/new">
              Start the first build
            </Link>
          </div>
        ) : (
          <div>
            {(projects.data ?? []).map((project) => (
              <div
                key={project.productId ?? '__none__'}
                className="project-row"
                aria-label={`project ${project.productId ?? 'unassigned'}`}
              >
                <span className="project-icon" aria-hidden="true">
                  ▣
                </span>
                <div>
                  <div className="project-name">{project.productId ?? 'Runs with no product'}</div>
                  <div className="project-sub">
                    {project.runs} run{project.runs === 1 ? '' : 's'}
                    {project.activeRuns > 0 ? ` · ${String(project.activeRuns)} in flight` : ''}
                  </div>
                </div>
                <span>
                  <StatusPill status={project.latestStatus} />
                </span>
                <span className="project-meta">{ago(project.lastActivityAt)}</span>
                <span className="project-cost">
                  {project.costUsd === null ? (
                    <span className="muted" title="No model usage was recorded for these runs">
                      —
                    </span>
                  ) : (
                    formatUsd(project.costUsd)
                  )}
                </span>
                <Link className="btn small ghost" to={`/runs/${encodeURIComponent(project.latestRunId)}`}>
                  Open →
                </Link>
              </div>
            ))}
          </div>
        )}
      </section>

      <p className="muted" style={{ marginTop: 14, fontSize: 12 }}>
        <Pill tone="idle">derived</Pill>{' '}
        A project is the set of runs that carry the same product id. There is no separate project
        record to create, rename or delete.
      </p>
    </>
  );
}
