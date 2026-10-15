import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { RUN_STATUSES } from '@buildasaas/contracts';
import type { RunStatus } from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ErrorNote, StatusChip, Time } from '../components';

export function RunsPage(): ReactElement {
  const client = useClient();
  const navigate = useNavigate();
  const [status, setStatus] = useState<RunStatus | undefined>(undefined);
  const runs = useQuery({
    queryKey: ['runs', status ?? 'all'],
    queryFn: () => client.listRuns(status === undefined ? {} : { status }),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Runs</h1>
          <p>Every run the system has recorded, newest first.</p>
        </div>
        <button type="button" className="btn primary" onClick={() => void navigate('/runs/new')}>
          New run
        </button>
      </div>
      <div className="tabs" role="group" aria-label="filter by status">
        <button type="button" className="tab" aria-pressed={status === undefined} onClick={() => setStatus(undefined)}>
          all
        </button>
        {RUN_STATUSES.map((value) => (
          <button
            key={value}
            type="button"
            className="tab"
            aria-pressed={status === value}
            onClick={() => setStatus(value)}
          >
            {value}
          </button>
        ))}
      </div>
      {runs.isError ? <ErrorNote error={runs.error} /> : null}
      {runs.data === undefined ? (
        runs.isPending ? <p className="muted">Loading…</p> : null
      ) : runs.data.length === 0 ? (
        <div className="card empty">No runs{status === undefined ? ' yet' : ` with status ${status}`}.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Run</th>
                <th>Kind</th>
                <th>Status</th>
                <th>Requested</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {runs.data.map((run) => (
                <tr key={run.runId}>
                  <td>
                    <Link className="mono" to={`/runs/${encodeURIComponent(run.runId)}`}>
                      {run.runId}
                    </Link>
                  </td>
                  <td>{run.kind}</td>
                  <td>
                    <StatusChip status={run.status} />
                  </td>
                  <td>
                    <Time at={run.requestedAt} />
                  </td>
                  <td className="muted">{run.reason ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
