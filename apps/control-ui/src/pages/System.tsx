import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent, ReactElement } from 'react';

import { SetKillSwitchBodySchema } from '@buildasaas/contracts';
import type { SetKillSwitchBody } from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ErrorNote, Pill, Time, ago } from '../components';

type Scope = SetKillSwitchBody['scope'];

/** A queue count as printed. `null` means the count was not taken, which is not a count of zero. */
function count(value: number | null): string {
  return value === null ? 'unknown' : String(value);
}

function alertSummary(alert: unknown): string {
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

/**
 * The kill switch. Engaging or releasing takes two clicks: the first states exactly what will happen,
 * the second does it. A switch stops the engine's own work; it does not undo anything already done.
 */
function KillSwitchPanel(): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const switches = useQuery({ queryKey: ['kill-switch'], queryFn: () => client.killSwitches() });
  const [scope, setScope] = useState<Scope>('global');
  const [scopeRef, setScopeRef] = useState('');
  const [reason, setReason] = useState('');
  const [armed, setArmed] = useState<SetKillSwitchBody | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const set = useMutation({
    mutationFn: (body: SetKillSwitchBody) => client.setKillSwitch(body),
    onSuccess: async () => {
      setArmed(null);
      setReason('');
      await queryClient.invalidateQueries();
    },
  });

  const arm = (enabled: boolean) => (event?: FormEvent) => {
    event?.preventDefault();
    const body = SetKillSwitchBodySchema.safeParse({
      scope,
      // Empty is sent as null so the schema names the missing reference, not a generic length error.
      scopeRef: scope === 'global' || scopeRef.trim() === '' ? null : scopeRef.trim(),
      enabled,
      reason: reason.trim(),
    });
    if (!body.success) {
      setProblem(body.error.issues.map((issue) => issue.message).join('; '));
      return;
    }
    setProblem(null);
    setArmed(body.data);
  };

  const describe = (body: SetKillSwitchBody): string =>
    `${body.enabled ? 'Engage' : 'Release'} the ${body.scope} kill switch${body.scopeRef === null ? '' : ` for '${body.scopeRef}'`}`;

  return (
    <section className="card" aria-label="kill switch">
      <div className="card-head">
        <h2>Kill switch</h2>
        <Pill tone={(switches.data ?? []).some((record) => record.enabled) ? 'danger' : 'ok'}>
          {(switches.data ?? []).some((record) => record.enabled) ? 'engaged' : 'released'}
        </Pill>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        Stop the engine globally, for one product, or for one agent. It does not undo work already
        applied.
      </p>
      <form className="stack" onSubmit={arm(true)}>
        <div className="grid-2 tight">
          <label>
            Scope
            <select
              value={scope}
              onChange={(event) => {
                setScope(event.target.value as Scope);
                setArmed(null);
              }}
            >
              <option value="global">global</option>
              <option value="product">product</option>
              <option value="agent">agent</option>
            </select>
          </label>
          {scope === 'global' ? null : (
            <label>
              {scope === 'product' ? 'Product id' : 'Agent id'}
              <input
                value={scopeRef}
                onChange={(event) => {
                  setScopeRef(event.target.value);
                  setArmed(null);
                }}
              />
            </label>
          )}
        </div>
        <label>
          Reason
          <input
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setArmed(null);
            }}
            placeholder="Why — this is recorded in the audit log"
          />
        </label>
        {problem !== null ? (
          <p className="error" role="alert">
            {problem}
          </p>
        ) : null}
        {armed === null ? (
          <div className="row">
            <button type="submit" className="btn danger small">
              Engage…
            </button>
            <button type="button" className="btn ghost small" onClick={arm(false)}>
              Release…
            </button>
          </div>
        ) : (
          <div className="row" role="group" aria-label="confirm">
            <strong>{describe(armed)}?</strong>
            <button
              type="button"
              className={`btn small ${armed.enabled ? 'danger' : 'approve'}`}
              disabled={set.isPending}
              onClick={() => set.mutate(armed)}
            >
              Confirm
            </button>
            <button type="button" className="btn ghost small" onClick={() => setArmed(null)}>
              Cancel
            </button>
          </div>
        )}
        {set.isError ? <ErrorNote error={set.error} /> : null}
      </form>

      <h3 style={{ marginTop: 20 }}>Current switches</h3>
      {switches.isError ? <ErrorNote error={switches.error} /> : null}
      {(switches.data ?? []).length === 0 ? (
        <div className="empty">{switches.isPending ? 'Loading…' : 'No switch has ever been set.'}</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Scope</th>
                <th>Reference</th>
                <th>State</th>
                <th>Reason</th>
                <th>Set</th>
              </tr>
            </thead>
            <tbody>
              {(switches.data ?? []).map((record) => (
                <tr key={record.id}>
                  <td>{record.scope}</td>
                  <td className="mono">{record.scopeRef ?? '—'}</td>
                  <td>
                    <Pill tone={record.enabled ? 'danger' : 'ok'}>
                      {record.enabled ? 'engaged' : 'released'}
                    </Pill>
                  </td>
                  <td>{record.reason}</td>
                  <td>
                    <Time at={record.at} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Raised by the alert rules. Acknowledging records that you saw it; it resolves nothing. */
function AlertsPanel(): ReactElement {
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
    <section className="card" aria-label="alerts">
      <div className="card-head">
        <h2>Alerts</h2>
        <div className="tabs" style={{ margin: 0 }} role="group" aria-label="filter alerts">
          <button
            type="button"
            className="tab"
            aria-pressed={unackedOnly}
            onClick={() => setUnackedOnly(true)}
          >
            unacknowledged
          </button>
          <button
            type="button"
            className="tab"
            aria-pressed={!unackedOnly}
            onClick={() => setUnackedOnly(false)}
          >
            all
          </button>
        </div>
      </div>
      {alerts.isError ? <ErrorNote error={alerts.error} /> : null}
      {ack.isError ? <ErrorNote error={ack.error} /> : null}
      {(alerts.data ?? []).length === 0 ? (
        <div className="empty">{alerts.isPending ? 'Loading…' : 'No alerts.'}</div>
      ) : (
        <ul className="plain-list">
          {(alerts.data ?? []).map((alert) => (
            <li key={alert.seq} style={{ alignItems: 'flex-start' }}>
              <div>
                <div style={{ fontWeight: 600 }}>{alertSummary(alert.alert)}</div>
                <div className="muted" style={{ fontSize: 12 }}>
                  #{alert.seq} · <Time at={alert.at} /> ({ago(alert.at)})
                  {alert.ackedBy === null ? '' : ` · acknowledged by ${alert.ackedBy}`}
                </div>
                <pre className="ops">{JSON.stringify(alert.alert, null, 2)}</pre>
              </div>
              {alert.ackedBy === null ? (
                <button
                  type="button"
                  className="btn ghost small"
                  disabled={ack.isPending}
                  onClick={() => ack.mutate(alert.seq)}
                >
                  Acknowledge
                </button>
              ) : (
                <Pill tone="ok">acknowledged</Pill>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * System Health: the measured aggregate, then the controls that change it. The previous Alerts and
 * Kill switch pages fold in here — they were two destinations for one question.
 */
export function SystemPage(): ReactElement {
  const client = useClient();
  const health = useQuery({ queryKey: ['system', 'health'], queryFn: () => client.systemHealth() });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>System health</h1>
          <p>Each figure below was measured when this page was loaded. Nothing here is assumed.</p>
        </div>
        <div className="page-head-actions">
          {health.data === undefined ? null : (
            <Pill tone={health.data.ok ? 'ok' : 'danger'}>
              {health.data.ok ? 'All operational' : 'Needs attention'}
            </Pill>
          )}
        </div>
      </div>

      {health.isError ? <ErrorNote error={health.error} /> : null}
      {health.data === undefined ? (
        <p className="muted">Checking…</p>
      ) : (
        <>
          <section className="card" aria-label="measurements">
            <div className="card-head">
              <h2>Measurements</h2>
              <span className="muted" style={{ fontSize: 12 }}>
                checked <Time at={health.data.checkedAt} />
              </span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Component</th>
                  <th>State</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>API</td>
                  <td>
                    <Pill tone="ok">answering</Pill>
                  </td>
                  <td className="muted">this page was served by it</td>
                </tr>
                <tr>
                  <td>Database</td>
                  <td>
                    <Pill tone={health.data.database.ok ? 'ok' : 'danger'}>
                      {health.data.database.ok ? 'answering' : 'not answering'}
                    </Pill>
                  </td>
                  <td className="muted">{health.data.database.detail ?? 'SELECT 1 succeeded'}</td>
                </tr>
                <tr>
                  <td>Queue</td>
                  <td>
                    {health.data.queue === null ? (
                      <Pill tone="idle">not configured</Pill>
                    ) : health.data.queue.failed === null ? (
                      <Pill tone="idle">depth unknown</Pill>
                    ) : (
                      <Pill tone={health.data.queue.failed > 0 ? 'warn' : 'ok'}>
                        {health.data.queue.failed > 0 ? 'failures waiting' : 'healthy'}
                      </Pill>
                    )}
                  </td>
                  <td className="muted">
                    {health.data.queue === null
                      ? 'no queue is available to this API'
                      : `${count(health.data.queue.waiting)} waiting · ${count(health.data.queue.active)} active · ${count(health.data.queue.failed)} failed`}
                  </td>
                </tr>
                <tr>
                  <td>Kill switches</td>
                  <td>
                    <Pill tone={health.data.killSwitches.engaged > 0 ? 'danger' : 'ok'}>
                      {health.data.killSwitches.engaged === 0
                        ? 'none engaged'
                        : `${String(health.data.killSwitches.engaged)} engaged`}
                    </Pill>
                  </td>
                  <td className="muted">
                    {health.data.killSwitches.global === null
                      ? 'no global stop'
                      : `global: ${health.data.killSwitches.global.reason}`}
                  </td>
                </tr>
                <tr>
                  <td>Alerts</td>
                  <td>
                    <Pill tone={health.data.alerts.unacked > 0 ? 'warn' : 'ok'}>
                      {String(health.data.alerts.unacked)} unacknowledged
                    </Pill>
                  </td>
                  <td className="muted">raised by the alert rules</td>
                </tr>
                <tr>
                  <td>Console</td>
                  <td>
                    <Pill tone={health.data.console.built ? 'ok' : 'idle'}>
                      {health.data.console.built ? 'served' : 'not served'}
                    </Pill>
                  </td>
                  <td className="muted">
                    {health.data.console.built
                      ? 'this build is served by the API'
                      : 'the API is serving no console build'}
                  </td>
                </tr>
                <tr>
                  <td>Worker subsystems</td>
                  <td>
                    {health.data.subsystems.length === 0 ? (
                      <Pill tone="warn">none registered</Pill>
                    ) : (
                      <span className="row" style={{ gap: 6 }}>
                        {health.data.subsystems.map((name) => (
                          <Pill key={name} tone="info">
                            {name}
                          </Pill>
                        ))}
                      </span>
                    )}
                  </td>
                  <td className="muted">
                    a worker with no registered subsystem refuses to boot
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          <div className="home-grid">
            <KillSwitchPanel />
            <AlertsPanel />
          </div>
        </>
      )}
    </>
  );
}
