import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import { useClient } from '../api/context';
import { ApprovalCard, ErrorNote } from '../components';

export function ApprovalsPage(): ReactElement {
  const client = useClient();
  const pending = useQuery({ queryKey: ['approvals', 'pending'], queryFn: () => client.pendingApprovals() });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p>Actions waiting on a human. Read the exact operations before you decide.</p>
        </div>
      </div>
      {pending.isError ? <ErrorNote error={pending.error} /> : null}
      {pending.data === undefined ? (
        pending.isPending ? <p className="muted">Loading…</p> : null
      ) : pending.data.length === 0 ? (
        <div className="card empty">Nothing is waiting for a decision.</div>
      ) : (
        <div className="stack">
          {pending.data.map((approval) => (
            <ApprovalCard key={approval.id} approval={approval} />
          ))}
        </div>
      )}
    </>
  );
}
