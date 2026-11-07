import { useState } from 'react';
import type { ReactElement } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { RUN_STATUSES } from '@buildasaas/contracts';
import type { RunStatus } from '@buildasaas/contracts';

import {
  Button,
  EmptyState,
  ErrorState,
  Page,
  Section,
  Skeleton,
  Tabs,
} from '../../components/ui.js';
import { useControlRuns } from '../../control/hooks.js';
import { fmtDate, plural } from '../../format.js';
import { RunStatusChip, errorMessage } from './shared.js';

type Filter = 'all' | RunStatus;

const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  ...RUN_STATUSES.map((status) => ({
    id: status,
    label: status.charAt(0).toUpperCase() + status.slice(1),
  })),
];

/**
 * Every run the control plane has recorded, newest first, filtered by the one state an operator is
 * looking for. `unresolved` is a filter of its own: it is not a failure, and it needs a human.
 */
export function Runs(): ReactElement {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  const runs = useControlRuns(filter === 'all' ? undefined : filter);

  return (
    <Page
      title="Runs"
      description="Every run the control plane recorded, refreshed every few seconds. A run is recorded before it is queued."
      actions={
        <>
          <Button
            icon="refresh"
            onClick={() => {
              void runs.refetch();
            }}
          >
            Refresh
          </Button>
          <Button icon="play" variant="primary" onClick={() => void navigate('/runs/new')}>
            New run
          </Button>
        </>
      }
    >
      <Tabs items={FILTERS} value={filter} onChange={setFilter} label="Filter runs by status" />

      <Section
        title={filter === 'all' ? 'All runs' : `${filter.charAt(0).toUpperCase()}${filter.slice(1)} runs`}
        description={runs.data === undefined ? 'Reading the run list.' : plural(runs.data.length, 'run')}
      >
        {runs.isPending ? (
          <Skeleton lines={6} label="Loading runs" />
        ) : runs.isError ? (
          <ErrorState
            title="Runs could not be read"
            message={errorMessage(runs.error)}
            onRetry={() => {
              void runs.refetch();
            }}
          />
        ) : runs.data === undefined || runs.data.length === 0 ? (
          <EmptyState
            icon="play"
            title={filter === 'all' ? 'No runs yet' : `No ${filter} runs`}
            body={
              filter === 'all'
                ? 'Start a run and it appears here as soon as it is recorded, before a worker picks it up.'
                : 'Nothing recorded in this state right now. Clear the filter to see every run.'
            }
            actions={
              filter === 'all' ? (
                <Button icon="play" variant="primary" onClick={() => void navigate('/runs/new')}>
                  New run
                </Button>
              ) : (
                <Button icon="refresh" onClick={() => setFilter('all')}>
                  Show all runs
                </Button>
              )
            }
          />
        ) : (
          <div className="table-wrap" tabIndex={0}>
            <table>
              <caption className="visually-hidden">
                {filter === 'all' ? 'All control-plane runs' : `Control-plane runs with status ${filter}`}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Run</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Status</th>
                  <th scope="col">Requested</th>
                  <th scope="col">Product / project</th>
                  <th scope="col">Reason</th>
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
                      <RunStatusChip status={run.status} />
                    </td>
                    <td>{fmtDate(run.requestedAt)}</td>
                    <td>
                      {run.productId === null ? (
                        <span className="muted">—</span>
                      ) : (
                        <span className="mono small">{run.productId}</span>
                      )}
                    </td>
                    <td>{run.reason === null ? <span className="muted">—</span> : run.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </Page>
  );
}
