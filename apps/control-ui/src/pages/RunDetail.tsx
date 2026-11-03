import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { Link, useParams } from 'react-router-dom';

import { ApiError } from '../api/client';
import { useClient } from '../api/context';
import { ApprovalCard, ErrorNote, StatusChip, Time } from '../components';
import { declinedParts, formatUsageCost, relatedRunCandidates, summarizeUsage } from '../usage';
import type { DeclinedPart, RunUsage } from '../usage';

type Tab = 'timeline' | 'approvals';

function CancellationControl({ runId }: { runId: string }): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const cancel = useMutation({
    mutationFn: () => client.cancelRun(runId, reason.trim() === '' ? {} : { reason: reason.trim() }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['run', runId] }),
  });
  return (
    <section className="card" aria-label="cancel run" style={{ marginTop: 20 }}>
      <h2>Request cancellation</h2>
      <p>Cancellation requests a stop; it does not undo effects or guarantee an immediate stop.</p>
      {cancel.isSuccess ? (
        <p role="status">Cancellation requested. Follow the run status and timeline for the outcome.</p>
      ) : (
        <div className="stack">
          <label>
            Cancellation reason (optional)
            <textarea value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} rows={2} />
          </label>
          <button type="button" className="btn danger" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            Request cancellation
          </button>
          {cancel.isError ? <ErrorNote error={cancel.error} /> : null}
        </div>
      )}
    </section>
  );
}

/**
 * A stage's `detail` is prose (a plan, a summary, a failure reason) and is shown as text; the rest of
 * the payload stays JSON. Escaped in a JSON string, a multi-line plan reads as one unbroken line.
 */
function EventPayload({ payload }: { payload: unknown }): ReactElement {
  if (
    typeof payload === 'object' &&
    payload !== null &&
    typeof (payload as { detail?: unknown }).detail === 'string'
  ) {
    const { detail, ...rest } = payload as { detail: string } & Record<string, unknown>;
    return (
      <div>
        <pre>{JSON.stringify(rest, null, 2)}</pre>
        <pre className="detail">{detail}</pre>
      </div>
    );
  }
  return <pre>{JSON.stringify(payload, null, 2)}</pre>;
}

/** What the run spent on models, in total and per stage, from its `model.usage` events. */
function UsagePanel({ usage }: { usage: RunUsage }): ReactElement {
  const count = (value: number): string => value.toLocaleString('en-US');
  return (
    <section className="card" aria-label="model usage" style={{ marginTop: 20 }}>
      <h2>Model usage</h2>
      <p>
        Estimated cost: <strong>{formatUsageCost(usage)}</strong> over {usage.calls} recorded call
        {usage.calls === 1 ? '' : 's'} · {count(usage.tokensIn)} tokens in (
        {count(usage.cachedTokensIn)} cached) · {count(usage.tokensOut)} out
      </p>
      <p className="muted">Only recorded completed calls are shown; failed attempts or missing events may be absent.</p>
      {usage.unknownCalls > 0 ? (
        <p className="muted">
          The cost of {usage.unknownCalls} call{usage.unknownCalls === 1 ? ' was' : 's was'} not
          reported. Amounts are estimates based on configured prices, not provider invoices.
        </p>
      ) : null}
      <table aria-label="by stage">
        <thead>
          <tr>
            <th>Stage</th>
            <th>Calls</th>
            <th>Estimated cost</th>
            <th>Tokens in</th>
            <th>Tokens out</th>
          </tr>
        </thead>
        <tbody>
          {usage.byStage.map((stage) => (
            <tr key={stage.stage}>
              <td>{stage.stage}</td>
              <td>{stage.calls}</td>
              <td>{formatUsageCost(stage)}</td>
              <td>{count(stage.tokensIn)}</td>
              <td>{count(stage.tokensOut)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {usage.bySpecialist.length === 0 ? null : (
        <table aria-label="by specialist" style={{ marginTop: 12 }}>
          <thead>
            <tr>
              <th>Specialist</th>
              <th>Calls</th>
              <th>Estimated cost</th>
              <th>Tokens in</th>
              <th>Tokens out</th>
            </tr>
          </thead>
          <tbody>
            {usage.bySpecialist.map((entry) => (
              <tr key={entry.specialist}>
                <td>{entry.specialist}</td>
                <td>{entry.calls}</td>
                <td>{formatUsageCost(entry)}</td>
                <td>{count(entry.tokensIn)}</td>
                <td>{count(entry.tokensOut)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** What the run was asked and did not do, because a rule of the repository forbids it. */
function DeclinesPanel({ parts }: { parts: readonly DeclinedPart[] }): ReactElement {
  return (
    <section className="card" aria-label="declined parts" style={{ marginTop: 20 }}>
      <h2>Declined by the rules guard</h2>
      <p className="muted">
        These parts of the brief conflict with a rule the repository states, so no specialist
        implemented them. Change the rule, not the brief, if they should be built.
      </p>
      <ul>
        {parts.map((part) => (
          <li key={`${part.specification}|${part.rule}`}>
            <q>{part.specification}</q> — conflicts with <q>{part.rule}</q>
            {part.why === '' ? null : <span className="muted"> ({part.why})</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RunDetailPage(): ReactElement {
  const client = useClient();
  const runId = useParams().runId ?? '';
  const [tab, setTab] = useState<Tab>('timeline');
  const run = useQuery({ queryKey: ['run', runId], queryFn: () => client.getRun(runId) });
  const events = useQuery({
    queryKey: ['run', runId, 'events'],
    queryFn: () => client.runEvents(runId),
  });
  const approvals = useQuery({
    queryKey: ['run', runId, 'approvals'],
    queryFn: () => client.runApprovals(runId),
  });
  // The research, build and release runs this one is linked to; a candidate that is not recorded is
  // simply not shown (a 404 is not retried).
  const candidates = run.data === undefined ? [] : relatedRunCandidates(run.data);
  const related = useQueries({
    queries: candidates.map((candidate) => ({
      queryKey: ['run', candidate.runId],
      queryFn: () => client.getRun(candidate.runId),
    })),
  });

  if (run.error instanceof ApiError && run.error.status === 404) {
    return (
      <div className="card empty">
        No run <code>{runId}</code> is recorded. <Link to="/">Back to runs</Link>
      </div>
    );
  }
  if (run.isError) {
    return <ErrorNote error={run.error} />;
  }
  if (run.data === undefined) {
    return <p className="muted">Loading…</p>;
  }
  const data = run.data;
  const pending = (approvals.data ?? []).filter((approval) => approval.decidedAt === null).length;
  const usage = summarizeUsage(events.data ?? []);
  const declined = declinedParts(events.data ?? []);
  const linked = candidates.flatMap((candidate, index) => {
    const found = related[index]?.data;
    return found === undefined ? [] : [{ ...candidate, status: found.status }];
  });

  return (
    <>
      <div className="page-head">
        <div>
          <p>
            <Link to="/">Runs</Link> /
          </p>
          <h1 className="mono">{data.runId}</h1>
        </div>
        <StatusChip status={data.status} />
      </div>
      {data.status === 'unresolved' ? (
        <div className="banner danger">
          This run's outcome is unknown: an effect may or may not have been applied. Check the
          timeline before re-running anything.
        </div>
      ) : null}
      <dl className="card meta">
        <div>
          <dt>Kind</dt>
          <dd>{data.kind}</dd>
        </div>
        <div>
          <dt>Actor</dt>
          <dd>{data.actor}</dd>
        </div>
        <div>
          <dt>Product</dt>
          <dd>{data.productId ?? '—'}</dd>
        </div>
        <div>
          <dt>Requested</dt>
          <dd>
            <Time at={data.requestedAt} />
          </dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>
            <Time at={data.startedAt} />
          </dd>
        </div>
        <div>
          <dt>Finished</dt>
          <dd>
            <Time at={data.finishedAt} />
          </dd>
        </div>
        <div>
          <dt>Attempt</dt>
          <dd>{data.attempt ?? '—'}</dd>
        </div>
        <div>
          <dt>Reason</dt>
          <dd>{data.reason ?? '—'}</dd>
        </div>
      </dl>
      {data.status === 'pending' || data.status === 'running' ? <CancellationControl key={data.runId} runId={data.runId} /> : null}
      {linked.length === 0 ? null : (
        <section className="card" aria-label="related runs" style={{ marginTop: 20 }}>
          <h2>Related runs</h2>
          <ul>
            {linked.map((entry) => (
              <li key={entry.runId}>
                {entry.relation}:{' '}
                <Link className="mono" to={`/runs/${encodeURIComponent(entry.runId)}`}>
                  {entry.runId}
                </Link>{' '}
                <StatusChip status={entry.status} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {declined.length === 0 ? null : <DeclinesPanel parts={declined} />}
      {usage === null ? null : <UsagePanel usage={usage} />}

      <div className="tabs" role="group" aria-label="run sections" style={{ marginTop: 20 }}>
        <button
          type="button"
          className="tab"
          aria-pressed={tab === 'timeline'}
          onClick={() => setTab('timeline')}
        >
          timeline ({events.data?.length ?? '…'})
        </button>
        <button
          type="button"
          className="tab"
          aria-pressed={tab === 'approvals'}
          onClick={() => setTab('approvals')}
        >
          approvals{pending > 0 ? ` (${pending} pending)` : ''}
        </button>
      </div>

      {tab === 'timeline' ? (
        events.isError ? (
          <ErrorNote error={events.error} />
        ) : (events.data ?? []).length === 0 ? (
          <div className="card empty">
            {events.isPending ? 'Loading…' : 'No events recorded for this run yet.'}
          </div>
        ) : (
          <ol className="card timeline" style={{ padding: 0 }}>
            {(events.data ?? []).map((event) => (
              <li key={event.seq}>
                <span className="mono muted">#{event.seq}</span>
                <span>
                  <strong>{event.type}</strong>
                  <br />
                  <small className="muted">
                    <Time at={event.at} /> · {event.actor}
                  </small>
                </span>
                <EventPayload payload={event.payload} />
              </li>
            ))}
          </ol>
        )
      ) : approvals.isError ? (
        <ErrorNote error={approvals.error} />
      ) : (approvals.data ?? []).length === 0 ? (
        <div className="card empty">No approvals raised for this run.</div>
      ) : (
        <div className="stack">
          {(approvals.data ?? []).map((approval) => (
            <ApprovalCard key={approval.id} approval={approval} showRun={false} />
          ))}
        </div>
      )}
    </>
  );
}
