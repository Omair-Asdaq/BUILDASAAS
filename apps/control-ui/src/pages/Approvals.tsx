import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import type { GovernancePatterns } from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ApprovalCard, ErrorNote, Pill } from '../components';

/**
 * What humans decided at each gate, so far. Analysis only: a gate approved every time is a question
 * for an operator (does it still earn its interruption?), never a change the system makes on its own.
 */
function GateHistory({ data }: { data: GovernancePatterns }): ReactElement | null {
  if (data.patterns.length === 0) {
    return null;
  }
  return (
    <section className="card" aria-label="gate history" style={{ marginTop: 20 }}>
      <h2>Gate history</h2>
      <p className="muted">
        From the last {data.decisionsRead} decisions. Analysis only — nothing here changes a gate or
        decides an approval.
      </p>
      <table>
        <thead>
          <tr>
            <th>Gate</th>
            <th>Decided</th>
            <th>Approved</th>
            <th>Denied</th>
            <th>Median wait</th>
            <th>Pattern</th>
          </tr>
        </thead>
        <tbody>
          {data.patterns.map((gate) => (
            <tr key={gate.gateKey}>
              <td className="mono">{gate.gateKey}</td>
              <td>{gate.decided}</td>
              <td>{gate.approved}</td>
              <td>{gate.denied}</td>
              <td>
                {gate.medianLatencyMs === null
                  ? '—'
                  : `${Math.round(gate.medianLatencyMs / 1000)} s`}
              </td>
              <td title={gate.note}>{gate.pattern}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.patterns
        .filter((gate) => gate.pattern === 'always-approved' || gate.pattern === 'always-denied')
        .map((gate) => (
          <p key={gate.gateKey} className="muted">
            <span className="mono">{gate.gateKey}</span>: {gate.note}
          </p>
        ))}
    </section>
  );
}

export function ApprovalsPage(): ReactElement {
  const client = useClient();
  const pending = useQuery({
    queryKey: ['approvals', 'pending'],
    queryFn: () => client.pendingApprovals(),
  });
  const history = useQuery({
    queryKey: ['governance', 'patterns'],
    queryFn: () => client.governancePatterns(),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Approval inbox</h1>
          <p>Review consequential actions before the system is allowed to proceed.</p>
        </div>
        <div className="page-head-actions">
          <Pill tone={pending.data !== undefined && pending.data.length > 0 ? 'warn' : 'ok'}>
            {pending.data === undefined
              ? 'checking…'
              : `${String(pending.data.length)} pending`}
          </Pill>
        </div>
      </div>

      {pending.isError ? <ErrorNote error={pending.error} /> : null}
      {pending.data === undefined ? (
        pending.isPending ? (
          <p className="muted">Loading…</p>
        ) : null
      ) : pending.data.length === 0 ? (
        <div className="card highlight">
          <h2 style={{ marginBottom: 4 }}>Nothing needs your attention</h2>
          <p className="muted" style={{ margin: 0 }}>
            Nothing executes until an authorised operator approves it. When something does, it
            appears here and in the live stream.
          </p>
        </div>
      ) : (
        <>
          <div className="card highlight">
            <h2 className="approval-title" style={{ fontSize: 22 }}>
              {pending.data.length} action{pending.data.length === 1 ? '' : 's'} need
              {pending.data.length === 1 ? 's' : ''} your attention
            </h2>
            <p className="muted" style={{ margin: 0 }}>
              Nothing executes until an authorized operator approves it.
            </p>
          </div>
          <div className="stack" style={{ marginTop: 18 }}>
            {pending.data.map((approval) => (
              <ApprovalCard key={approval.id} approval={approval} />
            ))}
          </div>
        </>
      )}
      {history.data === undefined ? null : <GateHistory data={history.data} />}
    </>
  );
}
