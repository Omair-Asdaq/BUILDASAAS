import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';

import type { Approval, RunStatus } from '@buildasaas/contracts';

import { ApiError } from './api/client';
import { useClient } from './api/context';

/**
 * What each persisted state means to an operator. `unresolved` is spelled out because it is the one
 * most easily misread: the system cannot attest to the outcome, which is neither a failure nor a pass.
 */
const STATUS_HELP: Record<RunStatus, string> = {
  pending: 'Recorded; waiting for dispatch or a worker to start it',
  running: 'A worker is executing it',
  succeeded: 'Every stage succeeded',
  failed: 'A stage failed or was denied',
  unresolved: 'Outcome unknown — an effect may or may not have applied; needs a human to look',
  canceled:
    'Stopped because an operator asked it to — a verdict about intent, not proof an effect was undone',
};

export function StatusChip({ status }: { status: RunStatus }): ReactElement {
  return (
    <span className={`chip ${status}`} title={STATUS_HELP[status]}>
      {status}
    </span>
  );
}

export function Time({ at }: { at: string | number | null }): ReactElement {
  if (at === null) {
    return <span className="muted">—</span>;
  }
  const date = new Date(at);
  return (
    <time dateTime={date.toISOString()} title={date.toISOString()}>
      {date.toLocaleString()}
    </time>
  );
}

export function ErrorNote({ error }: { error: unknown }): ReactElement {
  const message =
    error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Something went wrong';
  return (
    <p className="error" role="alert">
      {message}
    </p>
  );
}

/**
 * One approval: the exact operations being authorised (never a summary), and the decision. A denial
 * cannot be sent without a reason; the API enforces the same rule.
 */
export function ApprovalCard({ approval, showRun = true }: { approval: Approval; showRun?: boolean }): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const [rationale, setRationale] = useState('');
  const decide = useMutation({
    mutationFn: (outcome: 'approved' | 'denied') =>
      outcome === 'approved'
        ? client.decide(approval.id, { outcome, rationale })
        : client.decide(approval.id, { outcome, rationale: rationale.trim() }),
    onSettled: () => queryClient.invalidateQueries(),
  });
  const decided = approval.decidedAt !== null;

  return (
    <article className="card" aria-label={`approval ${approval.gateKey}`}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong>
          {approval.gateKey} <span className="muted">· {approval.stageId}</span>
        </strong>
        {showRun ? <Link to={`/runs/${encodeURIComponent(approval.runId)}`}>{approval.runId}</Link> : null}
      </div>
      <div className="muted">
        Raised <Time at={approval.raisedAt} />
        {approval.requiredRoles.length > 0 ? ` · requires ${approval.requiredRoles.join(' or ')}` : ''}
      </div>
      <ul className="ops" aria-label="operations">
        {approval.operations.map((operation) => (
          <li key={operation}>{operation}</li>
        ))}
      </ul>
      {decided ? (
        <p>
          <strong>{approval.outcome}</strong> by {approval.actor ?? 'unknown'} <Time at={approval.decidedAt} />
          {approval.rationale ? ` — ${approval.rationale}` : ''}
        </p>
      ) : (
        <div className="stack">
          <label>
            Rationale (required to deny)
            <textarea
              value={rationale}
              onChange={(event) => setRationale(event.target.value)}
              rows={2}
              style={{ minHeight: 52, fontFamily: 'inherit' }}
            />
          </label>
          <div className="row">
            <button
              type="button"
              className="btn primary"
              disabled={decide.isPending}
              onClick={() => decide.mutate('approved')}
            >
              Approve
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={decide.isPending || rationale.trim() === ''}
              onClick={() => decide.mutate('denied')}
            >
              Deny
            </button>
          </div>
          {decide.isError ? <ErrorNote error={decide.error} /> : null}
        </div>
      )}
    </article>
  );
}
