import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement } from 'react';

import type { KnowledgeItemView } from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ErrorNote, Pill, Time } from '../components';

/**
 * What the system learned, grouped by memory layer. Everything here is a stored item the API already
 * holds — this screen adds no interpretation: a `stale` or `deprecated` item says so, and an item
 * whose provenance is unverified says that too.
 */
export function KnowledgePage(): ReactElement {
  const client = useClient();
  const [projectId, setProjectId] = useState('');
  const asked = projectId.trim() === '' ? undefined : projectId.trim();
  const items = useQuery({
    queryKey: ['knowledge', asked ?? 'shared'],
    queryFn: () => client.knowledge(asked),
  });

  const layers = new Map<string, KnowledgeItemView[]>();
  for (const item of items.data ?? []) {
    const group = layers.get(item.layer) ?? [];
    group.push(item);
    layers.set(item.layer, group);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Knowledge</h1>
          <p>
            What the system recorded while it worked: failures, decisions and discoveries, with the
            provenance each one carries.
          </p>
        </div>
        <div className="page-head-actions">
          <label style={{ minWidth: 260 }}>
            Project id <span className="hint">(empty: the shared layers only)</span>
            <input
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              placeholder="studioflow"
            />
          </label>
        </div>
      </div>

      {items.isError ? <ErrorNote error={items.error} /> : null}
      {items.isPending ? (
        <p className="muted">Loading…</p>
      ) : items.data !== undefined && items.data.length === 0 ? (
        <div className="card empty">
          No knowledge has been recorded{asked === undefined ? '' : ` for '${asked}'`} yet.
        </div>
      ) : (
        <div className="stack">
          {[...layers].map(([layer, group]) => (
            <section key={layer} className="card" aria-label={`knowledge layer ${layer}`}>
              <div className="card-head">
                <h2>{layer}</h2>
                <span className="muted" style={{ fontSize: 12 }}>
                  {group.length} item{group.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="table-wrap" style={{ border: 0 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Statement</th>
                      <th>Topic</th>
                      <th>Confidence</th>
                      <th>Provenance</th>
                      <th>Recorded</th>
                      <th>State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.map((item) => (
                      <tr key={item.id}>
                        <td style={{ maxWidth: 460 }}>{item.statement}</td>
                        <td className="mono muted">{item.topic}</td>
                        <td>{item.confidence.toFixed(2)}</td>
                        <td className="mono muted" style={{ fontSize: 12 }}>
                          {item.provenanceSource ?? '—'}
                          {item.evidenceCount > 0 ? ` · ${String(item.evidenceCount)} evidence` : ''}
                        </td>
                        <td>
                          <Time at={item.createdAt} />
                        </td>
                        <td>
                          <div className="row" style={{ gap: 6 }}>
                            {item.hasFailure ? <Pill tone="warn">failure</Pill> : null}
                            {item.stale ? <Pill tone="idle">stale</Pill> : null}
                            {item.deprecated ? <Pill tone="danger">deprecated</Pill> : null}
                            {item.supersededBy !== null ? <Pill tone="idle">superseded</Pill> : null}
                            {!item.hasFailure &&
                            !item.stale &&
                            !item.deprecated &&
                            item.supersededBy === null ? (
                              <Pill tone="ok">{item.status}</Pill>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
