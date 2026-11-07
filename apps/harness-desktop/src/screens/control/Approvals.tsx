import { useState } from 'react';
import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';

import type { Approval } from '@buildasaas/contracts';

import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Page,
  Section,
  Skeleton,
  Stat,
  Textarea,
  useToast,
} from '../../components/ui.js';
import { useDecideApproval, useGovernance, usePendingApprovals } from '../../control/hooks.js';
import { fmtMs } from '../../format.js';
import { errorMessage, fmtWhen } from './control-kit.js';

/**
 * One approval. The operations are listed exactly as the run asked to perform them — never a
 * summary — because the decision authorises those operations and nothing else. A denial cannot be
 * sent without a reason; the API enforces the same rule.
 */
function PendingApproval({ approval }: { approval: Approval }): ReactElement {
  const decide = useDecideApproval();
  const { notify } = useToast();
  const [rationale, setRationale] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const reason = rationale.trim();
  const busy = decide.isPending;
  const busyOutcome = decide.variables?.body.outcome;

  const decideNow = (outcome: 'approved' | 'denied'): void => {
    if (outcome === 'denied' && reason === '') {
      setProblem('A denial must say why. Nothing was sent.');
      return;
    }
    setProblem(null);
    decide.mutate(
      {
        id: approval.id,
        body:
          outcome === 'approved'
            ? { outcome: 'approved', rationale: reason }
            : { outcome: 'denied', rationale: reason },
      },
      {
        onSuccess: (decided) => {
          notify({
            title: `Approval ${decided.outcome ?? outcome}`,
            message: `${approval.gateKey} · ${approval.runId}`,
            tone: outcome === 'approved' ? 'ok' : 'warn',
          });
        },
        onError: (caught) => {
          setProblem(errorMessage(caught));
        },
      },
    );
  };

  return (
    <Card as="article" className="stack">
      <div className="row space-between">
        <div>
          <h2 className="mono">{approval.gateKey}</h2>
          <p className="muted small">
            Stage <span className="mono">{approval.stageId}</span> · raised {fmtWhen(approval.raisedAt)}
          </p>
        </div>
        <div className="row">
          {approval.requiredRoles.length === 0 ? (
            <Chip tone="neutral">no role required</Chip>
          ) : (
            approval.requiredRoles.map((role) => (
              <Chip key={role} tone="info" icon="shield">
                role: {role}
              </Chip>
            ))
          )}
        </div>
      </div>

      <p className="muted small">
        Run{' '}
        <Link className="mono" to={`/runs/${encodeURIComponent(approval.runId)}`}>
          {approval.runId}
        </Link>
      </p>

      <div>
        <h3>Exact operations</h3>
        {approval.operations.length === 0 ? (
          <InlineNote tone="warn">
            No operation was recorded with this approval. Ask the run owner what it would do before
            deciding — this window cannot vouch for an empty list.
          </InlineNote>
        ) : (
          <ul className="ops" aria-label={`operations for ${approval.gateKey}`}>
            {approval.operations.map((operation, index) => (
              <li key={`${String(index)}-${operation}`}>{operation}</li>
            ))}
          </ul>
        )}
      </div>

      <Field label="Rationale" hint="Required to deny. Recorded with the decision in the audit log.">
        {(props) => (
          <Textarea
            {...props}
            rows={2}
            value={rationale}
            disabled={busy}
            placeholder="Why you decided this — the run keeps this text"
            onChange={(event) => setRationale(event.target.value)}
          />
        )}
      </Field>

      {problem === null ? null : <InlineNote tone="danger">{problem}</InlineNote>}

      <div className="row">
        <Button
          variant="primary"
          icon="check"
          disabled={busy}
          loading={busy && busyOutcome === 'approved'}
          onClick={() => decideNow('approved')}
        >
          Approve
        </Button>
        <Button
          variant="danger"
          icon="x"
          disabled={busy || reason === ''}
          loading={busy && busyOutcome === 'denied'}
          onClick={() => decideNow('denied')}
        >
          Deny
        </Button>
        {reason === '' ? (
          <span className="muted small">A denial needs a rationale; an approval does not.</span>
        ) : null}
      </div>
    </Card>
  );
}

/**
 * What humans decided at each gate, so far. Analysis only: a gate approved every time is a question
 * for an operator (does it still earn its interruption?), never a change the system makes itself.
 */
function GateHistory(): ReactElement {
  const governance = useGovernance();
  const data = governance.data;
  return (
    <Section
      title="Gate history"
      description="Analysis only — nothing here changes a gate or decides an approval."
    >
      {governance.isPending ? <Skeleton lines={4} label="Loading gate history" /> : null}
      {governance.isError ? (
        <ErrorState
          title="Gate history could not be loaded"
          message={errorMessage(governance.error)}
          onRetry={() => void governance.refetch()}
        />
      ) : null}
      {data === undefined ? null : data.patterns.length === 0 ? (
        <EmptyState
          icon="shield"
          title="No gate has been decided yet"
          body="Once approvals are decided, this table shows how each gate has been treated. It never decides anything itself."
        />
      ) : (
        <div className="stack">
          <p className="muted small">
            From the last {data.decisionsRead} decision{data.decisionsRead === 1 ? '' : 's'}.
          </p>
          <div className="table-wrap" tabIndex={0}>
            <table>
              <caption className="visually-hidden">Decisions recorded per gate</caption>
              <thead>
                <tr>
                  <th scope="col">Gate</th>
                  <th scope="col" className="num">
                    Decided
                  </th>
                  <th scope="col" className="num">
                    Approved
                  </th>
                  <th scope="col" className="num">
                    Denied
                  </th>
                  <th scope="col" className="num">
                    Median wait
                  </th>
                  <th scope="col">Pattern</th>
                </tr>
              </thead>
              <tbody>
                {data.patterns.map((gate) => (
                  <tr key={gate.gateKey}>
                    <td className="mono">{gate.gateKey}</td>
                    <td className="num">{gate.decided}</td>
                    <td className="num">{gate.approved}</td>
                    <td className="num">{gate.denied}</td>
                    <td className="num">{fmtMs(gate.medianLatencyMs)}</td>
                    <td title={gate.note}>{gate.pattern}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.patterns
            .filter(
              (gate) => gate.pattern === 'always-approved' || gate.pattern === 'always-denied',
            )
            .map((gate) => (
              <p key={gate.gateKey} className="muted small">
                <span className="mono">{gate.gateKey}</span>: {gate.note}
              </p>
            ))}
        </div>
      )}
    </Section>
  );
}

export function ApprovalsPage(): ReactElement {
  const pending = usePendingApprovals();
  const waiting = pending.data?.length ?? 0;

  return (
    <Page
      eyebrow="Governance"
      title="Approvals"
      description="Actions waiting on a human. Read the exact operations before you decide."
      actions={
        <Button icon="refresh" onClick={() => void pending.refetch()}>
          Refresh
        </Button>
      }
    >
      <div className="stat-grid">
        <Stat
          label="Waiting for a decision"
          value={pending.data === undefined ? '…' : String(waiting)}
          tone={waiting > 0 ? 'warn' : 'ok'}
          icon={waiting > 0 ? 'alert' : 'check'}
          note={waiting > 0 ? 'the run is blocked until you decide' : 'nothing is blocked'}
        />
      </div>

      <Section
        title="Pending inbox"
        description="Each card shows the operations it authorises — never a summary."
      >
        {pending.isPending ? <Skeleton lines={5} label="Loading pending approvals" /> : null}
        {pending.isError ? (
          <ErrorState
            title="Pending approvals could not be loaded"
            message={errorMessage(pending.error)}
            onRetry={() => void pending.refetch()}
          />
        ) : null}
        {pending.data === undefined ? null : pending.data.length === 0 ? (
          <EmptyState
            icon="shield"
            title="Nothing is waiting for a decision"
            body="When a run reaches a gate it raises an approval here. The run stays paused until a person decides."
          />
        ) : (
          <div className="stack">
            {pending.data.map((approval) => (
              <PendingApproval key={approval.id} approval={approval} />
            ))}
          </div>
        )}
      </Section>

      <GateHistory />
    </Page>
  );
}
