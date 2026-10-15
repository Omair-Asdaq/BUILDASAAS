import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement } from 'react';

import { useClient } from '../api/context';
import { ErrorNote, Time } from '../components';

function summary(alert: unknown): string {
  if (alert !== null && typeof alert === 'object') {
    const record = alert as Record<string, unknown>;
    for (const key of ['message', 'summary', 'rule', 'name']) {
      if (typeof record[key] === 'string') {
        return record[key];
      }
    }
  }
  return 'alert';
}

export function AlertsPage(): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const [unackedOnly, setUnackedOnly] = useState(true);
  const alerts = useQuery({
    queryKey: ['alerts', unackedOnly ? 'unacked' : 'all'],
    queryFn: () => client.alerts({ unacked: unackedOnly }),
  });
  const ack = useMutation({
    mutationFn: (seq: number) => client.ackAlert(seq),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['alerts'] }),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Alerts</h1>
          <p>Raised by the alert rules. Acknowledging records that you saw it; it does not resolve anything.</p>
        </div>
      </div>
      <div className="tabs" role="group" aria-label="filter alerts">
        <button type="button" className="tab" aria-pressed={unackedOnly} onClick={() => setUnackedOnly(true)}>
          unacknowledged
        </button>
        <button type="button" className="tab" aria-pressed={!unackedOnly} onClick={() => setUnackedOnly(false)}>
          all
        </button>
      </div>
      {alerts.isError ? <ErrorNote error={alerts.error} /> : null}
      {ack.isError ? <ErrorNote error={ack.error} /> : null}
      {(alerts.data ?? []).length === 0 ? (
        <div className="card empty">{alerts.isPending ? 'Loading…' : 'No alerts.'}</div>
      ) : (
        <div className="stack">
          {(alerts.data ?? []).map((alert) => (
            <article key={alert.seq} className="card" aria-label={`alert ${alert.seq}`}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>{summary(alert.alert)}</strong>
                <span className="muted mono">#{alert.seq}</span>
              </div>
              <div className="muted">
                <Time at={alert.at} />
              </div>
              <pre className="ops">{JSON.stringify(alert.alert, null, 2)}</pre>
              {alert.ackedBy === null ? (
                <button
                  type="button"
                  className="btn"
                  disabled={ack.isPending}
                  onClick={() => ack.mutate(alert.seq)}
                >
                  Acknowledge
                </button>
              ) : (
                <p className="muted">
                  Acknowledged by {alert.ackedBy} <Time at={alert.ackedAt} />
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </>
  );
}
