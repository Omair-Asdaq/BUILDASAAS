import { useState } from 'react';
import type { ReactElement } from 'react';

import type { Alert } from '@buildasaas/contracts';

import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  InlineNote,
  Page,
  Section,
  Skeleton,
  Stat,
  Tabs,
  useToast,
} from '../../components/ui.js';
import { useAckAlert, useAlerts } from '../../control/hooks.js';
import { errorMessage, fmtWhen } from './control-kit.js';

type Filter = 'unacked' | 'all';

/** Reads the first string a rule put under one of these keys; an unexpected shape reads as absent. */
function alertField(alert: unknown, keys: readonly string[]): string | null {
  if (typeof alert !== 'object' || alert === null) {
    return null;
  }
  const record = alert as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') {
      return value;
    }
  }
  return null;
}

function severityTone(severity: string | null): 'ok' | 'warn' | 'danger' | 'info' | 'neutral' {
  switch (severity?.toLowerCase()) {
    case 'critical':
    case 'fatal':
    case 'high':
    case 'error':
      return 'danger';
    case 'warning':
    case 'warn':
    case 'medium':
      return 'warn';
    case 'low':
    case 'info':
    case 'notice':
      return 'info';
    default:
      return 'neutral';
  }
}

/**
 * One alert, raw payload included: the alert rules are free to add fields this window does not know,
 * and an operator should be able to read what was actually raised rather than only the summary the
 * card happens to pick out. Acknowledging records that someone saw it; it resolves nothing.
 */
function AlertCard({ alert }: { alert: Alert }): ReactElement {
  const ack = useAckAlert();
  const { notify } = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const severity = alertField(alert.alert, ['severity', 'level', 'priority']);
  const rule = alertField(alert.alert, ['rule', 'ruleId', 'rule_id', 'name']);
  const message = alertField(alert.alert, ['message', 'summary', 'detail', 'description']);
  const acked = alert.ackedBy !== null;

  const acknowledge = (): void => {
    setProblem(null);
    ack.mutate(alert.seq, {
      onSuccess: () => {
        notify({
          title: 'Alert acknowledged',
          message: `#${String(alert.seq)} — recorded as seen; nothing was resolved.`,
        });
      },
      onError: (caught) => setProblem(errorMessage(caught)),
    });
  };

  return (
    <Card as="article" className="stack">
      <div className="row space-between">
        <div className="row">
          <Chip
            tone={severityTone(severity)}
            icon={severityTone(severity) === 'danger' ? 'alert' : 'info'}
          >
            {severity === null ? 'severity not stated' : `severity: ${severity}`}
          </Chip>
          <strong>{message ?? 'Alert raised'}</strong>
        </div>
        <span className="muted mono small">#{alert.seq}</span>
      </div>

      <p className="muted small">
        Rule <span className="mono">{rule ?? 'not named'}</span> · raised {fmtWhen(alert.at)}
      </p>

      <div>
        <h3>Raw alert</h3>
        <pre className="json" aria-label={`raw alert ${String(alert.seq)}`}>
          {JSON.stringify(alert.alert, null, 2)}
        </pre>
      </div>

      {problem === null ? null : <InlineNote tone="danger">{problem}</InlineNote>}

      {acked ? (
        <div className="row">
          <Chip tone="ok" icon="check">
            acknowledged
          </Chip>
          <span className="muted small">
            by {alert.ackedBy} at {fmtWhen(alert.ackedAt)} — this records that it was seen; the alert
            itself is unchanged.
          </span>
        </div>
      ) : (
        <div className="row">
          <Button icon="check" loading={ack.isPending} disabled={ack.isPending} onClick={acknowledge}>
            Acknowledge
          </Button>
          <span className="muted small">Acknowledging does not resolve anything.</span>
        </div>
      )}
    </Card>
  );
}

export function AlertsPage(): ReactElement {
  const [filter, setFilter] = useState<Filter>('unacked');
  const alerts = useAlerts(filter === 'unacked');
  const count = alerts.data?.length ?? 0;

  return (
    <Page
      eyebrow="Governance"
      title="Alerts"
      description="Raised by the alert rules. Acknowledging records that you saw an alert; it does not resolve anything."
      actions={
        <Button icon="refresh" onClick={() => void alerts.refetch()}>
          Refresh
        </Button>
      }
    >
      <div className="stat-grid">
        <Stat
          label={filter === 'unacked' ? 'Unacknowledged' : 'Listed'}
          value={alerts.data === undefined ? '…' : String(count)}
          tone={filter === 'unacked' && count > 0 ? 'warn' : 'neutral'}
          icon={filter === 'unacked' && count > 0 ? 'alert' : 'info'}
          note={filter === 'unacked' ? 'nobody has seen these yet' : 'every alert the API returned'}
        />
      </div>

      <Section title="Alerts" description="As the API returned them; nothing is filtered out of this list.">
        <Tabs<Filter>
          items={[
            { id: 'unacked', label: 'Unacknowledged' },
            { id: 'all', label: 'All' },
          ]}
          value={filter}
          onChange={setFilter}
          label="Filter alerts"
        />

        {alerts.isPending ? <Skeleton lines={4} label="Loading alerts" /> : null}
        {alerts.isError ? (
          <ErrorState
            title="Alerts could not be loaded"
            message={errorMessage(alerts.error)}
            onRetry={() => void alerts.refetch()}
          />
        ) : null}
        {alerts.data === undefined ? null : alerts.data.length === 0 ? (
          <EmptyState
            icon="alert"
            title={filter === 'unacked' ? 'Nothing is unacknowledged' : 'No alerts have been raised'}
            body={
              filter === 'unacked'
                ? 'Every alert the API keeps has been acknowledged. Switch to “All” to read them again.'
                : 'The alert rules have not fired. Nothing is hidden here — the list is simply empty.'
            }
          />
        ) : (
          <div className="stack">
            {alerts.data.map((alert) => (
              <AlertCard key={alert.seq} alert={alert} />
            ))}
          </div>
        )}
      </Section>
    </Page>
  );
}
