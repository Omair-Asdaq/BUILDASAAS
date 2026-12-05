import { useQueries, useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';

import type { Deployment, ProjectSummary } from '@buildasaas/contracts';

import { ApiError } from '../api/client';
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
 * What a project's newest deployment says about it: the state to show, and whether there is a live product
 * to open.
 *
 * `null` (no deployment record for that run at all) reads as `not deployed` — which is true — while a run
 * whose deployments could not be read at all reads as `unknown`, so a failed request is never displayed as
 * a confident "nothing is deployed".
 */
export function projectDeploymentState(
  deployments: readonly Deployment[] | null,
): { label: 'deployed' | 'building' | 'not deployed' | 'attention' | 'unknown'; live: Deployment | null } {
  if (deployments === null) {
    return { label: 'unknown', live: null };
  }
  const latest = deployments[0];
  if (latest === undefined) {
    return { label: 'not deployed', live: null };
  }
  if (latest.state === 'succeeded') {
    // Only a deployment that recorded an endpoint is actually reachable through `/apps/<id>/`.
    return { label: 'deployed', live: latest.endpoint === null ? null : latest };
  }
  if (
    latest.state === 'requested' ||
    latest.state === 'preparing' ||
    latest.state === 'deploying' ||
    latest.state === 'verifying' ||
    latest.state === 'rollback_pending'
  ) {
    return { label: 'building', live: null };
  }
  // blocked / rejected / failed / unresolved: something needs a human's attention, and none of them is
  // "deployed". The card on the run's own page says which.
  return { label: 'attention', live: null };
}

/**
 * The projects list. A project is **derived**: there is no project record, so a row is the runs that
 * share a `productId`. Everything shown is a fact about those runs — the newest one's status, when it
 * last moved, and what the runs recorded in spend (an em dash when nothing was recorded, never $0.00).
 */
export function ProjectsPage(): ReactElement {
  const client = useClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => client.projects() });

  // Each project's own deployment history says whether a product is live. Read by **product**, because a
  // deployment belongs to the product: a succeeded run need not have deployed anything, and the live
  // product may have been released by a later release run than the one that built it.
  const rows = projects.data ?? [];
  const deploymentsFor = useQueries({
    queries: rows.map((project) => ({
      queryKey: ['project', project.productId, 'deployments'],
      queryFn: () => client.projectDeployments(project.productId ?? ''),
      enabled: project.productId !== null,
      // 404 is "this API has no deployment wiring", which will not change by asking again.
      retry: (count: number, error: unknown) =>
        !(error instanceof ApiError && error.status === 404) && count < 2,
    })),
  });
  const deploymentsOf = (index: number): readonly Deployment[] | null => {
    const query = deploymentsFor[index];
    if (query === undefined) {
      return null;
    }
    // A wired API that has not answered yet is "not deployed" only once it has; until then say unknown.
    if (query.data !== undefined) {
      return query.data;
    }
    return null;
  };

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
            {(projects.data ?? []).map((project, index) => {
              const deployment = projectDeploymentState(deploymentsOf(index));
              return (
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
                  <span>
                    <Pill
                      tone={
                        deployment.label === 'deployed'
                          ? 'ok'
                          : deployment.label === 'attention'
                            ? 'danger'
                            : deployment.label === 'building'
                              ? 'warn'
                              : 'idle'
                      }
                    >
                      {deployment.label}
                    </Pill>
                  </span>
                  {deployment.live !== null && project.productId !== null ? (
                    // The product is proxied at `/apps/<projectId>/` by the API, which resolves the id to
                    // the port its succeeded deployment recorded. There is no second origin to open.
                    <a
                      className="btn small"
                      href={`/apps/${encodeURIComponent(project.productId)}/`}
                      target="_blank"
                      rel="noreferrer"
                      title={`Deployment ${deployment.live.deploymentId} on 127.0.0.1:${String(deployment.live.endpoint?.port ?? 0)}`}
                    >
                      Open ↗
                    </a>
                  ) : null}
                  <Link className="btn small ghost" to={`/runs/${encodeURIComponent(project.latestRunId)}`}>
                    Open →
                  </Link>
                </div>
              );
            })}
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
