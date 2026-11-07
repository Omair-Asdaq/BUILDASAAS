import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import type { GatePattern } from '@buildasaas/contracts';

import type { ReferenceEntry, ReferenceKind } from '../../../shared/ipc.js';
import {
  Button,
  Card,
  Chip,
  CodeBlock,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Input,
  Page,
  Skeleton,
  Tabs,
  useToast,
} from '../../components/ui.js';
import { useGovernance, useReference } from '../../control/hooks.js';
import { fmtMs } from '../../format.js';
import { errorMessage } from './control-kit.js';

type KindFilter = 'all' | ReferenceKind;

const KINDS: readonly { id: ReferenceKind; label: string }[] = [
  { id: 'endpoint', label: 'endpoints' },
  { id: 'decision', label: 'decisions' },
  { id: 'doc', label: 'docs' },
  { id: 'run', label: 'runs' },
  { id: 'gate', label: 'gates' },
];

/**
 * A gate's recorded history as a reference entry. This is written from the governance response, not
 * copied out of an ADR: the numbers are what this deployment actually decided, and the note is the
 * API's own wording. Analysis only — it changes nothing.
 */
function gateEntry(gate: GatePattern): ReferenceEntry {
  const body = [
    `Gate: ${gate.gateKey}`,
    '',
    `Decisions: ${String(gate.decided)} (approved ${String(gate.approved)}, denied ${String(
      gate.denied,
    )}, edited ${String(gate.edited)}, escalated ${String(gate.escalated)})`,
    `Median wait: ${gate.medianLatencyMs === null ? 'not recorded' : fmtMs(gate.medianLatencyMs)}`,
    `Pattern: ${gate.pattern}`,
    `Note: ${gate.note}`,
    '',
    'This entry is generated from the decisions this deployment recorded. It is analysis only: it',
    'does not change the gate and it does not decide an approval.',
  ].join('\n');
  return {
    id: `gate:${gate.gateKey}`,
    kind: 'gate',
    title: gate.gateKey,
    body,
    citation: `gate:${gate.gateKey}`,
    tags: ['gate', gate.pattern, `${String(gate.decided)} decisions`],
  };
}

function matches(entry: ReferenceEntry, query: string): boolean {
  if (query === '') {
    return true;
  }
  const needle = query.toLowerCase();
  return [entry.title, entry.body, entry.citation, entry.id, ...entry.tags].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

/** One entry: the citation can be copied, and the orchestrator can be asked about it. */
function ReferenceDetail({ entry }: { entry: ReferenceEntry }): ReactElement {
  const navigate = useNavigate();
  const { notify } = useToast();
  const question = `Using ${entry.citation} (“${entry.title}”), what does this require before a run proceeds?`;

  const copyCitation = (): void => {
    try {
      void navigator.clipboard.writeText(entry.citation).then(
        () => notify({ title: 'Citation copied', message: entry.citation }),
        () =>
          notify({
            title: 'The citation could not be copied',
            message: entry.citation,
            tone: 'danger',
          }),
      );
    } catch {
      notify({
        title: 'This window cannot reach the clipboard',
        message: entry.citation,
        tone: 'danger',
      });
    }
  };

  return (
    <Card className="stack">
      <div className="row space-between">
        <div>
          <h2>{entry.title}</h2>
          <p className="muted small mono">{entry.citation}</p>
        </div>
        <Chip tone="info">{entry.kind}</Chip>
      </div>

      <div className="row">
        <Button icon="copy" onClick={copyCitation}>
          Copy citation
        </Button>
        <Button
          icon="wand"
          onClick={() => {
            void navigate(`/orchestrator?q=${encodeURIComponent(question)}`);
          }}
        >
          Ask orchestrator
        </Button>
      </div>
      <p className="muted small">
        The question is sent as <span className="mono">?q=</span> on the orchestrator route and
        quotes this citation: “{question}”
      </p>

      {entry.tags.length === 0 ? null : (
        <div className="row" aria-label="tags">
          {entry.tags.map((tag, index) => (
            <Chip key={`${String(index)}-${tag}`} tone="neutral">
              {tag}
            </Chip>
          ))}
        </div>
      )}

      <CodeBlock content={entry.body} label={`${entry.citation} body`} />
    </Card>
  );
}

/**
 * The reference the app reads from the repository (API routes and ADRs) plus the live gate entries
 * the governance endpoint reports. Static text is shown exactly as it is on disk; nothing here is
 * paraphrased, and no ADR text is duplicated inside a gate entry.
 */
export function ReferencePage(): ReactElement {
  const reference = useReference();
  const governance = useGovernance();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const entries = useMemo<ReferenceEntry[]>(() => {
    const gates = (governance.data?.patterns ?? []).map(gateEntry);
    return [...(reference.data ?? []), ...gates];
  }, [reference.data, governance.data]);

  const filtered = useMemo(
    () =>
      entries.filter(
        (entry) => (kind === 'all' || entry.kind === kind) && matches(entry, query.trim()),
      ),
    [entries, kind, query],
  );
  const selected = filtered.find((entry) => entry.id === selectedId) ?? filtered[0] ?? null;

  const counts = useMemo(() => {
    const map = new Map<ReferenceKind, number>();
    for (const entry of entries) {
      map.set(entry.kind, (map.get(entry.kind) ?? 0) + 1);
    }
    return map;
  }, [entries]);

  return (
    <Page
      title="Reference"
      description="API routes, decisions and gates, with the citation to quote when you ask the orchestrator."
      actions={
        <Button
          icon="refresh"
          onClick={() => {
            void reference.refetch();
            void governance.refetch();
          }}
        >
          Refresh
        </Button>
      }
    >
      {reference.isPending ? <Skeleton lines={6} label="Loading reference" /> : null}
      {reference.isError ? (
        <ErrorState
          title="The reference could not be loaded"
          message={errorMessage(reference.error)}
          onRetry={() => void reference.refetch()}
        />
      ) : null}
      {governance.isError ? (
        <InlineNote tone="warn">
          Live gate entries are unavailable: {errorMessage(governance.error)}. Everything read from
          the repository is still listed below.
        </InlineNote>
      ) : null}

      {reference.data === undefined ? null : (
        <div className="split">
          <Card className="panel-list stack">
            <div className="row space-between">
              <h2>Entries</h2>
              <span className="muted small">
                {String(filtered.length)} of {String(entries.length)}
              </span>
            </div>

            <Field label="Search" hint="Matches the title, citation, tags and body.">
              {(props) => (
                <Input
                  {...props}
                  type="search"
                  value={query}
                  placeholder="citation, title, tag or body"
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}
            </Field>

            <Tabs<KindFilter>
              items={[
                { id: 'all', label: 'all', count: entries.length },
                ...KINDS.map((item) => ({
                  id: item.id,
                  label: item.label,
                  count: counts.get(item.id) ?? 0,
                })),
              ]}
              value={kind}
              onChange={setKind}
              label="Filter reference by kind"
            />

            {entries.length === 0 ? (
              <EmptyState
                icon="book"
                title="No reference entries"
                body="Set a repository in Control settings → Harness. Routes are read from docs/API.md and decisions from docs/adr."
              />
            ) : filtered.length === 0 ? (
              <EmptyState
                icon="search"
                title="Nothing matches"
                body="No entry matches this search and kind. Clear the search or choose “all”."
              />
            ) : (
              <div className="entry-list">
                {filtered.map((entry) => {
                  const active = entry.id === selected?.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`entry-button${active ? ' active' : ''}`}
                      aria-current={active ? 'true' : undefined}
                      onClick={() => setSelectedId(entry.id)}
                    >
                      <span className="row space-between">
                        <strong>{entry.title}</strong>
                        <Chip tone="neutral">{entry.kind}</Chip>
                      </span>
                      <span className="entry-meta muted small mono">{entry.citation}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </Card>

          {selected === null ? (
            <Card className="panel-detail">
              <EmptyState
                icon="book"
                title="Nothing selected"
                body="Choose an entry to read its body, copy its citation, or ask the orchestrator about it."
              />
            </Card>
          ) : (
            <div className="panel-detail">
              <ReferenceDetail entry={selected} />
            </div>
          )}
        </div>
      )}
    </Page>
  );
}
