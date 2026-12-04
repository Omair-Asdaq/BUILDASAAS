import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';

import type { Approval, RunStatus } from '@buildasaas/contracts';

import { ApiError } from './api/client';
import { useClient } from './api/context';
import type { PhaseProgress } from './pipeline';

/**
 * What each persisted state means to an operator. `unresolved` is spelled out because it is the one
 * most easily misread: the system cannot attest to the outcome, which is neither a failure nor a pass.
 */
const STATUS_HELP: Record<RunStatus, string> = {
  pending: 'Recorded and queued; no worker has started it',
  running: 'A worker is executing it',
  succeeded: 'Every stage succeeded',
  failed: 'A stage failed or was denied',
  unresolved: 'Outcome unknown — an effect may or may not have applied; needs a human to look',
};

/** The tint each persisted state gets, as the mockup's status pills. */
const STATUS_TONE: Record<RunStatus, string> = {
  pending: 'idle',
  running: 'info',
  succeeded: 'ok',
  failed: 'danger',
  unresolved: 'warn',
};

export function StatusChip({ status }: { status: RunStatus }): ReactElement {
  return (
    <span className={`chip ${status}`} title={STATUS_HELP[status]}>
      {status}
    </span>
  );
}

/** The mockup's status pill: a tinted label with a leading dot. */
export function Pill({
  tone = 'idle',
  children,
  title,
}: {
  tone?: 'ok' | 'info' | 'warn' | 'danger' | 'violet' | 'idle';
  children: React.ReactNode;
  title?: string;
}): ReactElement {
  return (
    <span className={`pill ${tone}`} {...(title === undefined ? {} : { title })}>
      {children}
    </span>
  );
}

export function StatusPill({ status }: { status: RunStatus }): ReactElement {
  return <Pill tone={STATUS_TONE[status] as 'ok' | 'info' | 'warn' | 'danger' | 'idle'}>{status}</Pill>;
}

/**
 * The five-phase stepper from the mockups. A phase the run does not carry prints an em dash and stays
 * outside the count: showing a Deployment step "pending" on a run that never deploys would be a claim
 * about work that was never scheduled.
 */
export function Stepper({ progress }: { progress: readonly PhaseProgress[] }): ReactElement {
  return (
    <ol className="stepper" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      <div className="stepper-track">
        {progress.map((entry, index) => (
          <li key={entry.phase} className={`stepper-step ${entry.state}`}>
            <span className="stepper-dot" aria-hidden="true">
              {entry.state === 'done' ? '✓' : index + 1}
            </span>
            <span className="stepper-label">{entry.phase}</span>
            <span className="stepper-state">{entry.label}</span>
          </li>
        ))}
      </div>
    </ol>
  );
}

export function Progress({ fraction }: { fraction: number }): ReactElement {
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div
      className="progress"
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="pipeline progress"
    >
      <span style={{ width: `${percent}%` }} />
    </div>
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

/** How long ago, in the mockup's register ("2 min ago", "Yesterday"). */
export function ago(at: string | number | null): string {
  if (at === null) {
    return '—';
  }
  const then = typeof at === 'number' ? at : Date.parse(at);
  if (Number.isNaN(then)) {
    return '—';
  }
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 60) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${String(minutes)} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${String(hours)} hour${hours === 1 ? '' : 's'} ago`;
  }
  const days = Math.round(hours / 24);
  return days === 1 ? 'Yesterday' : `${String(days)} days ago`;
}

/** Elapsed time as `2m 14s`, from a start and an end (or now). */
export function elapsed(startedAt: string | null, finishedAt: string | null): string | null {
  if (startedAt === null) {
    return null;
  }
  const from = Date.parse(startedAt);
  const to = finishedAt === null ? Date.now() : Date.parse(finishedAt);
  if (Number.isNaN(from) || Number.isNaN(to) || to < from) {
    return null;
  }
  const total = Math.round((to - from) / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes === 0 ? `${String(seconds)}s` : `${String(minutes)}m ${String(seconds)}s`;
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
      <div className="card-head">
        <div>
          <h2 className="approval-title">{approval.gateKey}</h2>
          <p className="approval-sub">
            <span className="mono">{approval.stageId}</span>
            {showRun ? (
              <>
                {' · '}
                <Link to={`/runs/${encodeURIComponent(approval.runId)}`}>{approval.runId}</Link>
              </>
            ) : null}
          </p>
        </div>
        <Pill tone="warn">Requires a decision</Pill>
      </div>
      <p className="approval-body">
        The exact operations being authorised. Nothing runs until you decide.
      </p>
      <ul className="ops" aria-label="operations">
        {approval.operations.map((operation) => (
          <li key={operation}>{operation}</li>
        ))}
      </ul>
      <p className="approval-foot">
        <span>
          Raised <Time at={approval.raisedAt} /> ({ago(approval.raisedAt)})
        </span>
        {approval.requiredRoles.length > 0 ? (
          <span>requires {approval.requiredRoles.join(' or ')}</span>
        ) : null}
      </p>
      {decided ? (
        <p>
          <strong>{approval.outcome}</strong> by {approval.actor ?? 'unknown'}{' '}
          <Time at={approval.decidedAt} />
          {approval.rationale ? ` — ${approval.rationale}` : ''}
        </p>
      ) : (
        <div className="stack" style={{ marginTop: 14 }}>
          <label>
            Rationale <span className="hint">(required to deny)</span>
            <textarea
              value={rationale}
              onChange={(event) => setRationale(event.target.value)}
              rows={2}
              style={{ minHeight: 56 }}
            />
          </label>
          <div className="row">
            <button
              type="button"
              className="btn approve"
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
            {showRun ? (
              <Link className="btn ghost" to={`/runs/${encodeURIComponent(approval.runId)}`}>
                View details
              </Link>
            ) : null}
          </div>
          {decide.isError ? <ErrorNote error={decide.error} /> : null}
        </div>
      )}
    </article>
  );
}
