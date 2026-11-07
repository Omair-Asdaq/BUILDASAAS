import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { Icon } from '../components/icons.js';
import {
  Button,
  Card,
  Chip,
  CodeBlock,
  Dialog,
  EmptyState,
  ErrorState,
  InlineNote,
  Page,
  Section,
  Skeleton,
  useToast,
} from '../components/ui.js';
import { shortPath } from '../format.js';
import { useHarness, useSaveSettings, useSettings } from '../hooks.js';

const MAX_PREVIEW = 200_000;

function EmptyHarness({
  onChoose,
  onStarter,
}: {
  onChoose: () => void;
  onStarter: () => void;
}): ReactElement {
  return (
    <Card>
      <div className="harness-empty">
        <EmptyState
          icon="layers"
          title="No harness selected"
          body="Choose a folder that holds the eight component files, or create a valid starter tree in an empty folder."
          actions={
            <>
              <Button icon="folder" variant="primary" onClick={onChoose}>
                Choose harness folder…
              </Button>
              <Button icon="plus" onClick={onStarter}>
                Create starter harness…
              </Button>
            </>
          }
        />
        <div className="component-cheatsheet">
          <h2>The eight components</h2>
          <p className="muted small">
            Each component is a file, so a change is a diff. The validator refuses an unnamed skill, a
            template brace in always-on text, a script that does not ship, and a file off the surface.
          </p>
          <div className="cheatsheet-grid">
            {[
              ['systemprompt.md', 'Persona and top-level procedure.'],
              ['guardrails.md', 'Hard constraints that always apply.'],
              ['LongTermMEMORY.md', 'Durable domain facts.'],
              ['tool_guidance.md', 'When and how to use each tool.'],
              ['skills/<name>/SKILL.md', 'A procedure loaded on demand.'],
              ['sub_agents/<name>/AGENT.md', 'A worker with its own context.'],
              ['scripts/<file>', 'Deterministic helpers.'],
              ['plugin/<name>.ts', 'Code inside the tool loop.'],
            ].map(([path, description]) => (
              <div key={path} className="cheatsheet-item">
                <code>{path}</code>
                <span>{description}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}

export function Harness(): ReactElement {
  const settings = useSettings();
  const save = useSaveSettings();
  const { notify } = useToast();
  const harnessDir = settings.data?.harnessDir ?? null;
  const snapshot = useHarness(harnessDir);
  const [selected, setSelected] = useState<string | null>(null);
  const [starterDir, setStarterDir] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (snapshot.data === undefined) {
      return;
    }
    const paths = snapshot.data.files.map((file) => file.path);
    if (selected === null || !paths.includes(selected)) {
      setSelected(paths[0] ?? null);
    }
  }, [snapshot.data, selected]);

  const choose = async (): Promise<void> => {
    const picked = await window.harness.dialog.directory('Choose a harness folder');
    if (picked === null) {
      return;
    }
    save.mutate(
      { harnessDir: picked },
      {
        onError: (error) => {
          notify({
            title: 'Could not use that folder',
            message: error instanceof Error ? error.message : String(error),
            tone: 'danger',
          });
        },
      },
    );
    setSelected(null);
  };

  const pickStarter = async (): Promise<void> => {
    const picked = await window.harness.dialog.directory('Choose an empty folder for the starter harness');
    if (picked !== null) {
      setStarterDir(picked);
    }
  };

  const createStarter = async (): Promise<void> => {
    if (starterDir === null) {
      return;
    }
    setBusy(true);
    try {
      const created = await window.harness.harness.starter(starterDir);
      save.mutate(
        { harnessDir: starterDir },
        {
          onError: (error) => {
            notify({
              title: 'The starter was written but could not be remembered',
              message: error instanceof Error ? error.message : String(error),
              tone: 'warn',
            });
          },
        },
      );
      setStarterDir(null);
      notify({
        title: 'Starter harness created',
        message: `${String(created.files.length)} file(s) written and validated.`,
      });
    } catch (error) {
      notify({
        title: 'Could not create the starter harness',
        message: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    } finally {
      setBusy(false);
    }
  };

  const openFolder = async (): Promise<void> => {
    if (harnessDir === null) {
      return;
    }
    const error = await window.harness.shell.openPath(harnessDir);
    if (error !== '') {
      notify({ title: 'Could not open the folder', message: error, tone: 'danger' });
    }
  };

  const file = snapshot.data?.files.find((candidate) => candidate.path === selected) ?? null;
  const content = file === null ? '' : file.content;
  const truncated = content.length > MAX_PREVIEW;

  return (
    <Page
      eyebrow="Eight components, one tree"
      title="Harness"
      description="Inspect the editable surface, read every file, and see exactly why a proposal would be refused."
      actions={
        <>
          <Button icon="folder" onClick={() => void choose()}>
            {harnessDir === null ? 'Choose folder…' : 'Change folder…'}
          </Button>
          <Button icon="refresh" disabled={harnessDir === null} onClick={() => void snapshot.refetch()}>
            Revalidate
          </Button>
          <Button icon="external" variant="ghost" disabled={harnessDir === null} onClick={() => void openFolder()}>
            Open folder
          </Button>
        </>
      }
    >
      {harnessDir === null ? (
        <EmptyHarness onChoose={() => void choose()} onStarter={() => void pickStarter()} />
      ) : snapshot.isPending ? (
        <Skeleton lines={8} label="Loading the harness" />
      ) : snapshot.isError ? (
        <ErrorState
          title="The harness could not be read"
          message={snapshot.error instanceof Error ? snapshot.error.message : String(snapshot.error)}
          onRetry={() => {
            void snapshot.refetch();
          }}
        />
      ) : snapshot.data === undefined ? (
        <ErrorState title="No harness data" message="The folder returned no snapshot." />
      ) : (
        <>
          <div className="harness-summary">
            <div>
              <span className="muted small">Folder</span>
              <p className="path-line" title={harnessDir}>
                {shortPath(harnessDir, 96)}
              </p>
            </div>
            <Chip
              tone={snapshot.data.validation.ok ? 'ok' : 'danger'}
              icon={snapshot.data.validation.ok ? 'check' : 'alert'}
            >
              {snapshot.data.validation.ok
                ? `${String(snapshot.data.files.length)} files · valid`
                : `${String(snapshot.data.validation.problems.length)} problem(s)`}
            </Chip>
          </div>
          {snapshot.data.validation.ok ? null : (
            <Section title="Validation problems" description="A proposal with any of these is refused before it runs.">
              <ul className="problem-list">
                {snapshot.data.validation.problems.map((problem) => (
                  <li key={problem}>
                    <Icon name="alert" size={15} />
                    <span>{problem}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <div className="split harness-split">
            <Card className="panel-list">
              <div className="panel-head">
                <h2>Components</h2>
                <span className="muted small">{String(snapshot.data.files.length)} files</span>
              </div>
              <div className="component-groups">
                {snapshot.data.groups.map((group) => (
                  <section key={group.name} className="component-group">
                    <div className="component-group-head">
                      <strong>{group.name}</strong>
                      <span>{String(group.files.length)}</span>
                    </div>
                    <p className="muted small">{group.description}</p>
                    <div className="file-list">
                      {group.files.map((path) => (
                        <button
                          key={path}
                          type="button"
                          className={`file-button${path === selected ? ' active' : ''}`}
                          aria-current={path === selected ? 'true' : undefined}
                          onClick={() => setSelected(path)}
                        >
                          <Icon name="file" size={14} />
                          <span className="mono">{path}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
                {snapshot.data.offSurface.length > 0 ? (
                  <section className="component-group off-surface">
                    <div className="component-group-head">
                      <strong>Off surface</strong>
                      <span>{String(snapshot.data.offSurface.length)}</span>
                    </div>
                    <p className="muted small">These files are not one of the eight components.</p>
                    <div className="file-list">
                      {snapshot.data.offSurface.map((path) => (
                        <button
                          key={path}
                          type="button"
                          className={`file-button${path === selected ? ' active' : ''}`}
                          onClick={() => setSelected(path)}
                        >
                          <Icon name="file" size={14} />
                          <span className="mono">{path}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>
            </Card>
            <Card className="panel-detail">
              {file === null ? (
                <EmptyState
                  icon="file"
                  title="Choose a file"
                  body="Select a component on the left to read it."
                />
              ) : (
                <>
                  <div className="panel-head">
                    <div>
                      <h2 className="mono">{file.path}</h2>
                      <span className="muted small">
                        {String(content.length).toLocaleString()} characters
                        {truncated ? ` · showing the first ${String(MAX_PREVIEW).toLocaleString()}` : ''}
                      </span>
                    </div>
                    <div className="row">
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="copy"
                        onClick={() => {
                          void navigator.clipboard.writeText(content).catch(() => undefined);
                          notify({ title: 'File copied' });
                        }}
                      >
                        Copy
                      </Button>
                    </div>
                  </div>
                  <InlineNote>
                    Files are shown as data. Comments and instructions inside a harness file are not
                    executed by this app.
                  </InlineNote>
                  <CodeBlock content={truncated ? content.slice(0, MAX_PREVIEW) : content} label={file.path} />
                </>
              )}
            </Card>
          </div>
        </>
      )}

      <Dialog
        open={starterDir !== null}
        title="Create a starter harness?"
        description="This writes nine files into the chosen empty folder. It refuses to overwrite anything."
        onClose={() => setStarterDir(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setStarterDir(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void createStarter()}>
              Create starter harness
            </Button>
          </>
        }
      >
        <p className="path-line">{starterDir}</p>
      </Dialog>
    </Page>
  );
}
