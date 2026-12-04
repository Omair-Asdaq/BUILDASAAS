import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import { useClient } from '../api/context';
import { ErrorNote, Pill } from '../components';
import { formatUsd } from '../usage';

/** A nullable number as a displayable value. `null` is "not configured", never 0. */
function or(value: number | null, render: (n: number) => string): string {
  return value === null ? '—' : render(value);
}

function host(host: string | null): string {
  return host ?? '—';
}

/**
 * The effective configuration, read from `GET /api/settings`.
 *
 * Everything on this page is non-secret **by construction**: the API reads an allowlist of variables
 * and never touches a key, and it reduces a base URL to its host. So the page can state plainly that
 * no credential is shown rather than claiming it after the fact.
 */
export function SettingsPage(): ReactElement {
  const client = useClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => client.settings() });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>
            The configuration this deployment is running with. It is read-only here: these values come
            from the environment, and changing them means changing that and restarting.
          </p>
        </div>
        <div className="page-head-actions">
          <Pill tone="ok">no secret is shown</Pill>
        </div>
      </div>

      {settings.isError ? <ErrorNote error={settings.error} /> : null}
      {settings.isPending ? (
        <p className="muted">Loading…</p>
      ) : settings.data === undefined ? null : (
        <div className="stack">
          <section className="card" aria-label="operator">
            <h2>Operator</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              The principal every authenticated request acts as. It is configured, never requested.
            </p>
            <dl className="meta">
              <div>
                <dt>Name</dt>
                <dd className="mono">{settings.data.operator.name}</dd>
              </div>
              <div>
                <dt>Roles</dt>
                <dd>
                  {settings.data.operator.roles.length === 0 ? (
                    <span className="muted">none configured</span>
                  ) : (
                    <span className="row" style={{ gap: 6 }}>
                      {settings.data.operator.roles.map((role) => (
                        <Pill key={role} tone="info">
                          {role}
                        </Pill>
                      ))}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </section>

          <section className="card" aria-label="models">
            <h2>Model routes</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              The coder route builds; the reviewer route judges its work. Prices are the published
              rate per million tokens, and they are what the cost readout multiplies.
            </p>
            <div className="table-wrap" style={{ border: 0 }}>
              <table>
                <thead>
                  <tr>
                    <th>Route</th>
                    <th>Provider</th>
                    <th>Model</th>
                    <th>Host</th>
                    <th>In / 1M</th>
                    <th>Out / 1M</th>
                    <th>Cached / 1M</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Coder</td>
                    <td>{settings.data.models.provider}</td>
                    <td className="mono">{settings.data.models.name}</td>
                    <td className="mono muted">{host(settings.data.models.baseUrlHost)}</td>
                    <td>{or(settings.data.models.priceInPerMillion, (n) => `$${String(n)}`)}</td>
                    <td>{or(settings.data.models.priceOutPerMillion, (n) => `$${String(n)}`)}</td>
                    <td>{or(settings.data.models.priceCachedInPerMillion, (n) => `$${String(n)}`)}</td>
                  </tr>
                  <tr>
                    <td>Reviewer</td>
                    <td>{settings.data.review?.provider ?? <span className="muted">not configured</span>}</td>
                    <td className="mono">{settings.data.review?.name ?? '—'}</td>
                    <td className="mono muted">{host(settings.data.review?.baseUrlHost ?? null)}</td>
                    <td colSpan={3} className="muted">
                      {settings.data.review === null
                        ? 'no second route: review runs on the coder route, family-checked'
                        : 'its prices are set in the worker, not exposed here'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <dl className="kv" style={{ marginTop: 16 }}>
              <div>
                <dt>Cost cap</dt>
                <dd>
                  {settings.data.models.costCapUsd === null
                    ? 'no cap configured'
                    : formatUsd(settings.data.models.costCapUsd)}
                </dd>
              </div>
              <div>
                <dt>Coder family</dt>
                <dd className="mono">{settings.data.families.coder ?? '—'}</dd>
              </div>
              <div>
                <dt>Reviewer family</dt>
                <dd className="mono">{settings.data.families.reviewer ?? '—'}</dd>
              </div>
            </dl>
          </section>

          <div className="home-grid">
            <section className="card" aria-label="policy">
              <h2>Policy</h2>
              <p className="muted" style={{ fontSize: 13 }}>
                The actions the engine may take at all. Anything not listed is refused before it runs;
                an irreversible action additionally waits for approval.
              </p>
              {settings.data.policy.allowedActions.length === 0 ? (
                <Pill tone="danger">nothing allowed</Pill>
              ) : (
                <div className="row" style={{ gap: 6 }}>
                  {settings.data.policy.allowedActions.map((action) => (
                    <Pill key={action} tone="info">
                      {action}
                    </Pill>
                  ))}
                </div>
              )}
            </section>

            <section className="card" aria-label="sandbox">
              <h2>Sandbox</h2>
              <dl className="kv">
                <div>
                  <dt>Docker isolation</dt>
                  <dd>
                    <Pill tone={settings.data.sandbox.docker ? 'ok' : 'warn'}>
                      {settings.data.sandbox.docker ? 'enabled' : 'disabled'}
                    </Pill>
                  </dd>
                </div>
                <div>
                  <dt>Image</dt>
                  <dd className="mono">{settings.data.sandbox.image ?? '—'}</dd>
                </div>
                <div>
                  <dt>Egress hosts</dt>
                  <dd className="mono">
                    {settings.data.sandbox.egressHosts.length === 0
                      ? 'none'
                      : settings.data.sandbox.egressHosts.join(', ')}
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          <section className="card" aria-label="paths">
            <h2>Paths</h2>
            <dl className="kv">
              <div>
                <dt>Agent workspace root</dt>
                <dd className="mono">{settings.data.paths.agentWorkspaceRoot ?? '—'}</dd>
              </div>
              <div>
                <dt>Phase artifact root</dt>
                <dd className="mono">{settings.data.paths.phaseArtifactRoot ?? '—'}</dd>
              </div>
            </dl>
          </section>
        </div>
      )}
    </>
  );
}
