import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';

import { SetKillSwitchBodySchema } from '@buildasaas/contracts';
import type { KillSwitch, SetKillSwitchBody } from '@buildasaas/contracts';

import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Input,
  Page,
  Section,
  Select,
  Skeleton,
  Stat,
  Textarea,
  useToast,
} from '../../components/ui.js';
import { useKillSwitches, useSetKillSwitch } from '../../control/hooks.js';
import { errorMessage, fmtWhen } from './control-kit.js';

type Scope = SetKillSwitchBody['scope'];

const SCOPES: readonly { id: Scope; label: string; hint: string }[] = [
  { id: 'global', label: 'Global', hint: 'Every product and every agent stops taking new work.' },
  { id: 'product', label: 'Product', hint: 'Work for one product id stops; other products continue.' },
  { id: 'agent', label: 'Agent', hint: 'One agent id stops; the rest of the mesh continues.' },
];

function switchKey(record: KillSwitch): string {
  return `${record.scope}|${record.scopeRef ?? ''}`;
}

function newestFirst(records: readonly KillSwitch[]): KillSwitch[] {
  return [...records].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
}

/** The newest record for each scope/reference is that switch's current state. */
function latestPerSwitch(records: readonly KillSwitch[]): KillSwitch[] {
  const seen = new Set<string>();
  const latest: KillSwitch[] = [];
  for (const record of newestFirst(records)) {
    const key = switchKey(record);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    latest.push(record);
  }
  return latest;
}

/**
 * The kill switch. Engaging or releasing takes two clicks: the first states exactly what will happen
 * and why, the second does it. A switch stops the engine's own work; it does not undo anything that
 * was already done, and the reason is recorded in the audit log.
 */
export function KillSwitchPage(): ReactElement {
  const switches = useKillSwitches();
  const setSwitch = useSetKillSwitch();
  const { notify } = useToast();
  const [scope, setScope] = useState<Scope>('global');
  const [scopeRef, setScopeRef] = useState('');
  const [reason, setReason] = useState('');
  const [armed, setArmed] = useState<SetKillSwitchBody | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const records = switches.data;
  const current = useMemo(() => (records === undefined ? [] : latestPerSwitch(records)), [records]);
  const engaged = current.filter((record) => record.enabled).length;
  const released = current.length - engaged;

  const arm = (enabled: boolean): void => {
    if (scope !== 'global' && scopeRef.trim() === '') {
      setArmed(null);
      setProblem(`A ${scope} switch must name the ${scope === 'product' ? 'product' : 'agent'} it applies to.`);
      return;
    }
    if (reason.trim() === '') {
      setArmed(null);
      setProblem('A reason is required: it is recorded in the audit log with the change.');
      return;
    }
    const body = SetKillSwitchBodySchema.safeParse({
      scope,
      // Empty is sent as null so the schema names the missing reference rather than a length error.
      scopeRef: scope === 'global' || scopeRef.trim() === '' ? null : scopeRef.trim(),
      enabled,
      reason: reason.trim(),
    });
    if (!body.success) {
      setArmed(null);
      setProblem(body.error.issues.map((issue) => issue.message).join('; '));
      return;
    }
    setProblem(null);
    setArmed({
      scope: body.data.scope,
      scopeRef: body.data.scopeRef,
      enabled: body.data.enabled,
      reason: body.data.reason,
    });
  };

  const describe = (body: SetKillSwitchBody): string =>
    `${body.enabled ? 'Engage' : 'Release'} the ${body.scope} kill switch${
      body.scopeRef === null ? '' : ` for “${body.scopeRef}”`
    }`;

  const confirm = (body: SetKillSwitchBody): void => {
    setSwitch.mutate(body, {
      onSuccess: (saved) => {
        setArmed(null);
        setReason('');
        setProblem(null);
        notify({
          title: `${saved.enabled ? 'Engaged' : 'Released'} the ${saved.scope} kill switch`,
          message: saved.scopeRef === null ? saved.reason : `${saved.scopeRef} · ${saved.reason}`,
          tone: saved.enabled ? 'warn' : 'ok',
        });
      },
      onError: (caught) => setProblem(errorMessage(caught)),
    });
  };

  return (
    <Page
      eyebrow="Governance"
      title="Kill switch"
      description="Stop the engine globally, for one product, or for one agent. Every change records its reason."
      actions={
        <Button icon="refresh" onClick={() => void switches.refetch()}>
          Refresh
        </Button>
      }
    >
      <div className="stat-grid">
        <Stat
          label="Engaged now"
          value={records === undefined ? '…' : String(engaged)}
          tone={engaged > 0 ? 'danger' : 'ok'}
          icon={engaged > 0 ? 'stop' : 'check'}
          note={engaged > 0 ? 'work is being refused' : 'nothing is stopped'}
        />
        <Stat
          label="Released now"
          value={records === undefined ? '…' : String(released)}
          tone="neutral"
          icon="play"
          note="switches that were engaged and later released"
        />
        <Stat
          label="Recorded changes"
          value={records === undefined ? '…' : String(records.length)}
          tone="neutral"
          icon="activity"
          note="every engage and release in the audit log"
        />
      </div>

      <Section
        title="Set a switch"
        description="Two steps: state what will happen, then confirm it."
      >
        <InlineNote tone="info">
          A switch stops new work from starting. It does not undo anything already written, and it
          does not cancel a run mid-effect — check the run before you rely on it.
        </InlineNote>

        <div className="grid-2">
          <Field label="Scope" hint={SCOPES.find((item) => item.id === scope)?.hint}>
            {(props) => (
              <Select
                {...props}
                value={scope}
                disabled={setSwitch.isPending}
                onChange={(event) => {
                  setScope(event.target.value as Scope);
                  setArmed(null);
                }}
              >
                {SCOPES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          {scope === 'global' ? null : (
            <Field
              label={scope === 'product' ? 'Product id' : 'Agent id'}
              hint="Required: a product or agent switch names exactly one reference."
            >
              {(props) => (
                <Input
                  {...props}
                  className="mono"
                  value={scopeRef}
                  disabled={setSwitch.isPending}
                  placeholder={scope === 'product' ? 'product id' : 'agent id'}
                  onChange={(event) => {
                    setScopeRef(event.target.value);
                    setArmed(null);
                  }}
                />
              )}
            </Field>
          )}
        </div>

        <Field
          label="Reason"
          hint="Required. This text is recorded in the audit log with the change."
        >
          {(props) => (
            <Textarea
              {...props}
              rows={2}
              value={reason}
              disabled={setSwitch.isPending}
              placeholder="Why this switch is being set — the audit log keeps exactly this"
              onChange={(event) => {
                setReason(event.target.value);
                setArmed(null);
              }}
            />
          )}
        </Field>

        {problem === null ? null : (
          <InlineNote tone="danger">
            <span role="alert">{problem}</span>
          </InlineNote>
        )}

        {armed === null ? (
          <div className="row">
            <Button variant="danger" icon="stop" disabled={setSwitch.isPending} onClick={() => arm(true)}>
              Engage…
            </Button>
            <Button icon="play" disabled={setSwitch.isPending} onClick={() => arm(false)}>
              Release…
            </Button>
          </div>
        ) : (
          <div role="group" aria-label="Confirm the kill switch">
            <Card className="stack">
              <strong>{describe(armed)}</strong>
              <p className="muted small">
                Reason recorded in the audit log: “{armed.reason}”.{' '}
                {armed.enabled
                  ? 'New work in this scope will be refused from now on; nothing already done is undone.'
                  : 'New work in this scope will be accepted again; this does not retry anything that was refused.'}
              </p>
              <div className="row">
                <Button
                  variant={armed.enabled ? 'danger' : 'primary'}
                  loading={setSwitch.isPending}
                  disabled={setSwitch.isPending}
                  onClick={() => confirm(armed)}
                >
                  {armed.enabled ? 'Confirm engage' : 'Confirm release'}
                </Button>
                <Button
                  variant="ghost"
                  disabled={setSwitch.isPending}
                  onClick={() => setArmed(null)}
                >
                  Cancel
                </Button>
              </div>
            </Card>
          </div>
        )}
      </Section>

      <Section
        title="Current switches"
        description="The newest record for each scope and reference."
      >
        {switches.isPending ? <Skeleton lines={3} label="Loading kill switches" /> : null}
        {switches.isError ? (
          <ErrorState
            title="Kill switches could not be loaded"
            message={errorMessage(switches.error)}
            onRetry={() => void switches.refetch()}
          />
        ) : null}
        {records === undefined ? null : records.length === 0 ? (
          <EmptyState
            icon="shield"
            title="No switch has ever been set"
            body="Nothing is stopped. Engaged and released switches appear here with the reason that was recorded."
          />
        ) : (
          <div className="stack">
            <div className="table-wrap" tabIndex={0}>
              <table>
                <caption className="visually-hidden">Current kill switch state</caption>
                <thead>
                  <tr>
                    <th scope="col">Scope</th>
                    <th scope="col">Reference</th>
                    <th scope="col">State</th>
                    <th scope="col">Reason</th>
                    <th scope="col">Set</th>
                  </tr>
                </thead>
                <tbody>
                  {current.map((record) => (
                    <tr key={record.id}>
                      <td>{record.scope}</td>
                      <td className="mono">{record.scopeRef ?? 'every product and agent'}</td>
                      <td>
                        <Chip
                          tone={record.enabled ? 'danger' : 'ok'}
                          icon={record.enabled ? 'stop' : 'play'}
                        >
                          {record.enabled ? 'engaged' : 'released'}
                        </Chip>
                      </td>
                      <td>{record.reason}</td>
                      <td>{fmtWhen(record.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3>Every recorded change</h3>
            <div className="table-wrap" tabIndex={0}>
              <table>
                <caption className="visually-hidden">Kill switch history, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Scope</th>
                    <th scope="col">Reference</th>
                    <th scope="col">Change</th>
                    <th scope="col">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {newestFirst(records).map((record) => (
                    <tr key={`history-${record.id}`}>
                      <td>{fmtWhen(record.at)}</td>
                      <td>{record.scope}</td>
                      <td className="mono">{record.scopeRef ?? '—'}</td>
                      <td>{record.enabled ? 'engaged' : 'released'}</td>
                      <td>{record.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Section>
    </Page>
  );
}
