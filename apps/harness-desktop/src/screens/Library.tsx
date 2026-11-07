import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import type { HarnessLibraryEntry } from '@buildasaas/benchmark/harness-library';

import type { LibrarySelection, LibraryView } from '../../shared/ipc.js';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Page,
  Section,
  Skeleton,
  useToast,
} from '../components/ui.js';
import { fmtDate, fmtPercent, plural } from '../format.js';
import { useSaveSettings, useSettings } from '../hooks.js';

function experience(entry: HarnessLibraryEntry): string {
  return [
    '# EXPERIENCE',
    '',
    `cue: ${entry.experience.cue}`,
    `lesson: ${entry.experience.lesson}`,
    `confidence: ${entry.experience.confidence}`,
    '',
    'evidence:',
    ...entry.experience.evidence.map((line) => `- ${line}`),
    '',
    `task: ${entry.taskId} (${entry.taskSet})`,
    `adopted: ${entry.adoptedAt}`,
  ].join('\n');
}

function confidenceTone(confidence: 'high' | 'medium' | 'low'): 'ok' | 'info' | 'warn' {
  return confidence === 'high' ? 'ok' : confidence === 'medium' ? 'info' : 'warn';
}

export function Library(): ReactElement {
  const navigate = useNavigate();
  const settings = useSettings();
  const save = useSaveSettings();
  const { notify } = useToast();
  const libraryFile = settings.data?.libraryFile ?? null;
  const library = useQuery<LibraryView>({
    queryKey: ['library', libraryFile],
    queryFn: () => window.harness.library.load(libraryFile ?? ''),
    enabled: libraryFile !== null,
    retry: false,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [taskId, setTaskId] = useState('task-1');
  const [taskSet, setTaskSet] = useState('primary');
  const [taskDescription, setTaskDescription] = useState('');
  const [selection, setSelection] = useState<LibrarySelection[] | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (library.data === undefined) {
      return;
    }
    if (selectedId === null || !library.data.entries.some((entry) => entry.id === selectedId)) {
      setSelectedId(library.data.entries[0]?.id ?? null);
    }
  }, [library.data, selectedId]);

  const choose = async (): Promise<void> => {
    const picked = await window.harness.dialog.file('Choose the experience library', [
      { name: 'JSON', extensions: ['json'] },
    ]);
    if (picked !== null) {
      save.mutate(
        { libraryFile: picked },
        {
          onError: (caught) => {
            notify({
              title: 'Could not remember the library file',
              message: caught instanceof Error ? caught.message : String(caught),
              tone: 'danger',
            });
          },
        },
      );
    }
  };

  const create = async (): Promise<void> => {
    const picked = await window.harness.dialog.save('Create an empty harness library', 'harness-library.json');
    if (picked === null) {
      return;
    }
    try {
      await window.harness.library.create(picked);
      save.mutate({ libraryFile: picked });
      notify({ title: 'Empty library created', message: picked });
    } catch (caught) {
      notify({
        title: 'Could not create the library',
        message: caught instanceof Error ? caught.message : String(caught),
        tone: 'danger',
      });
    }
  };

  const previewSelection = async (): Promise<void> => {
    if (libraryFile === null) {
      return;
    }
    setSelecting(true);
    setError(null);
    try {
      const result = await window.harness.library.select(libraryFile, {
        id: taskId.trim() || 'task',
        set: taskSet.trim() || 'primary',
        description: taskDescription,
      });
      setSelection(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSelecting(false);
    }
  };

  const selected = library.data?.entries.find((entry) => entry.id === selectedId) ?? null;

  return (
    <Page
      eyebrow="Experience library"
      title="Library"
      description="Adopted harnesses with the lesson, evidence and confidence that justified them. Nothing is inherited automatically."
      actions={
        <>
          <Button icon="folder" onClick={() => void choose()}>
            {libraryFile === null ? 'Open library…' : 'Change library…'}
          </Button>
          <Button icon="plus" onClick={() => void create()}>
            Create empty
          </Button>
          <Button icon="refresh" variant="ghost" disabled={libraryFile === null} onClick={() => void library.refetch()}>
            Revalidate
          </Button>
        </>
      }
    >
      {libraryFile === null ? (
        <Card>
          <EmptyState
            icon="book"
            title="No experience library selected"
            body="Open a library JSON or create an empty one. An entry is a harness plus an EXPERIENCE.md note with evidence; it is refused without evidence."
            actions={
              <>
                <Button variant="primary" icon="folder" onClick={() => void choose()}>
                  Open library…
                </Button>
                <Button icon="plus" onClick={() => void create()}>
                  Create empty library
                </Button>
              </>
            }
          />
          <div className="library-shape">
            <h2>Entry shape</h2>
            <pre className="mini-json">{`{
  "version": 1,
  "entries": [{
    "id": "harness-…",
    "taskId": "task-1",
    "taskSet": "primary",
    "harness": [{ "path": "systemprompt.md", "content": "…" }],
    "experience": {
      "cue": "a schedule and roster must be reconciled",
      "lesson": "reopen every output before finishing",
      "evidence": ["reference failed; candidate succeeded"],
      "confidence": "low"
    },
    "adoptedAt": "2026-10-26T00:00:00.000Z"
  }]
}`}</pre>
          </div>
        </Card>
      ) : library.isPending ? (
        <Skeleton lines={6} label="Loading the experience library" />
      ) : library.isError ? (
        <ErrorState
          title="The library could not be read"
          message={library.error instanceof Error ? library.error.message : String(library.error)}
          onRetry={() => {
            void library.refetch();
          }}
        />
      ) : library.data === undefined ? (
        <ErrorState title="No library data" message="The file returned no library." />
      ) : (
        <>
          <div className="library-summary">
            <span className="path-line" title={libraryFile}>
              {libraryFile}
            </span>
            <Chip tone={library.data.entries.length === 0 ? 'neutral' : 'info'} icon="book">
              {plural(library.data.entries.length, 'entry', 'entries')}
            </Chip>
          </div>
          {library.data.entries.length === 0 ? (
            <Card>
              <EmptyState
                icon="book"
                title="The library is empty"
                body="An adopted harness appears here after a compose round reflects on a supported edit."
                actions={
                  <Button icon="wand" onClick={() => void navigate('/compose')}>
                    Open Compose
                  </Button>
                }
              />
            </Card>
          ) : (
            <div className="split library-split">
              <Card className="panel-list">
                <div className="panel-head">
                  <h2>Entries</h2>
                  <span className="muted small">{String(library.data.entries.length)}</span>
                </div>
                <div className="entry-list">
                  {library.data.entries.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      className={`entry-button${entry.id === selectedId ? ' active' : ''}`}
                      aria-current={entry.id === selectedId ? 'true' : undefined}
                      onClick={() => setSelectedId(entry.id)}
                    >
                      <span className="entry-cue">{entry.experience.cue}</span>
                      <span className="entry-meta">
                        <Chip tone={confidenceTone(entry.experience.confidence)}>
                          {entry.experience.confidence}
                        </Chip>
                        <span className="muted small">{entry.taskSet}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </Card>
              <Card className="panel-detail">
                {selected === null ? (
                  <EmptyState icon="book" title="Choose an entry" body="Select an entry on the left." />
                ) : (
                  <>
                    <div className="panel-head">
                      <div>
                        <h2>{selected.experience.cue}</h2>
                        <span className="muted small">
                          {selected.taskId} · {selected.taskSet} · adopted {fmtDate(selected.adoptedAt)}
                        </span>
                      </div>
                      <Chip tone={confidenceTone(selected.experience.confidence)}>
                        {selected.experience.confidence}
                      </Chip>
                    </div>
                    <section className="entry-section">
                      <h3>Lesson</h3>
                      <p>{selected.experience.lesson}</p>
                    </section>
                    <section className="entry-section">
                      <h3>Evidence</h3>
                      <ul className="evidence-list">
                        {selected.experience.evidence.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    </section>
                    <section className="entry-section">
                      <div className="row space-between">
                        <h3>EXPERIENCE.md</h3>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon="copy"
                          onClick={() => {
                            void navigator.clipboard.writeText(experience(selected)).catch(() => undefined);
                            notify({ title: 'EXPERIENCE.md copied' });
                          }}
                        >
                          Copy
                        </Button>
                      </div>
                      <pre className="experience">{experience(selected)}</pre>
                    </section>
                  </>
                )}
              </Card>
            </div>
          )}

          <Section
            title="Preview a task's selection"
            description="Ranks same-set entries by cue relevance. The preview is advisory; the editor still decides what to adapt."
          >
            <div className="grid-3">
              <Field label="Task id">
                {(props) => <Input {...props} value={taskId} onChange={(event) => setTaskId(event.target.value)} />}
              </Field>
              <Field label="Task set">
                {(props) => <Input {...props} value={taskSet} onChange={(event) => setTaskSet(event.target.value)} />}
              </Field>
              <Field label="Task description">
                {(props) => (
                  <Input
                    {...props}
                    value={taskDescription}
                    placeholder="reconcile the schedule, roster and budget"
                    onChange={(event) => setTaskDescription(event.target.value)}
                  />
                )}
              </Field>
            </div>
            <div className="row">
              <Button icon="search" loading={selecting} onClick={() => void previewSelection()}>
                Preview selection
              </Button>
            </div>
            {error !== null ? <ErrorState title="Selection failed" message={error} /> : null}
            {selection === null ? null : selection.length === 0 ? (
              <p className="muted">No same-set entry matches this task.</p>
            ) : (
              <div className="table-wrap" tabIndex={0}>
                <table>
                  <caption className="visually-hidden">Selected library entries</caption>
                  <thead>
                    <tr>
                      <th scope="col">Entry</th>
                      <th scope="col">Cue</th>
                      <th scope="col">Confidence</th>
                      <th scope="col">Relevance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selection.map((item) => (
                      <tr key={item.entry.id}>
                        <td className="mono">{item.entry.id}</td>
                        <td>{item.entry.experience.cue}</td>
                        <td>
                          <Chip tone={confidenceTone(item.entry.experience.confidence)}>
                            {item.entry.experience.confidence}
                          </Chip>
                        </td>
                        <td className="num">{fmtPercent(item.relevance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </Page>
  );
}
