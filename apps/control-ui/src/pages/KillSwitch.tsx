import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent, ReactElement } from 'react';

import { SetKillSwitchBodySchema } from '@buildasaas/contracts';
import type { SetKillSwitchBody } from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ErrorNote, Time } from '../components';

type Scope = SetKillSwitchBody['scope'];

/**
 * The kill switch. Engaging or releasing takes two clicks: the first states exactly what will happen,
 * the second does it. A switch stops the engine's own work; it does not undo anything already done.
 */
export function KillSwitchPage(): ReactElement {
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
    <>
      <div className="page-head">
        <div>
          <h1>Kill switch</h1>
          <p>Stop the engine globally, for one product, or for one agent.</p>
        </div>
      </div>

      <form className="card stack" onSubmit={arm(true)}>
        <div className="grid-2">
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
            <button type="submit" className="btn danger">
              Engage…
            </button>
            <button type="button" className="btn" onClick={arm(false)}>
              Release…
            </button>
          </div>
        ) : (
          <div className="row" role="group" aria-label="confirm">
            <strong>{describe(armed)}?</strong>
            <button
              type="button"
              className={`btn ${armed.enabled ? 'danger' : 'primary'}`}
              disabled={set.isPending}
              onClick={() => set.mutate(armed)}
            >
              Confirm
            </button>
            <button type="button" className="btn" onClick={() => setArmed(null)}>
              Cancel
            </button>
          </div>
        )}
        {set.isError ? <ErrorNote error={set.error} /> : null}
      </form>

      <h2 style={{ marginTop: 24 }}>Current switches</h2>
      {switches.isError ? <ErrorNote error={switches.error} /> : null}
      {(switches.data ?? []).length === 0 ? (
        <div className="card empty">{switches.isPending ? 'Loading…' : 'No switch has ever been set.'}</div>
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
                    <span className={`chip ${record.enabled ? 'failed' : 'succeeded'}`}>
                      {record.enabled ? 'engaged' : 'released'}
                    </span>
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
    </>
  );
}
