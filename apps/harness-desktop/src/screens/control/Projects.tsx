import { useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import {
  Button,
  Card,
  Chip,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Input,
  KeyValue,
  Page,
  Section,
  Skeleton,
  useToast,
} from '../../components/ui.js';
import {
  useCreateProject,
  useProjectActions,
  useProjectRuns,
  useProjects,
  usePromoteRun,
  useSetActiveProject,
} from '../../control/hooks.js';
import { shortPath } from '../../format.js';
import type { Project, PromotionPreview } from '../../../shared/ipc.js';
import { PathText, RunStatusChip, errorMessage, fmtTimestamp } from './shared.js';
import { ConfirmDialog } from './control-kit.js';

function ProjectCard({
  project,
  onActivate,
  onOpen,
  onShowRuns,
  activating,
  showing,
  onNewRun,
  onRename,
  onArchive,
  onUnregister,
}: {
  project: Project;
  onActivate: () => void;
  onOpen: () => void;
  onShowRuns: () => void;
  activating: boolean;
  showing: boolean;
  onNewRun: () => void;
  onRename: () => void;
  onArchive: () => void;
  onUnregister: () => void;
}): ReactElement {
  const active = project.status === 'active';
  return (
    <Card as="article">
      <div className="section-head">
        <div>
          <h2>{project.name}</h2>
          <p className="muted small">Updated {fmtTimestamp(project.updatedAt)}</p>
        </div>
        <Chip tone={active ? 'ok' : project.status === 'archived' ? 'neutral' : 'info'} icon={active ? 'check' : 'info'}>
          {project.status}
        </Chip>
      </div>
      <KeyValue
        items={[
          { label: 'Root', value: <PathText path={project.root} max={64} /> },
          { label: 'Git', value: project.gitInitialized ? 'initialised' : 'not initialised' },
          {
            label: 'Last run',
            value:
              project.lastRunId === null ? (
                <span className="muted">none</span>
              ) : (
                <Link className="mono" to={`/runs/${encodeURIComponent(project.lastRunId)}`}>
                  {project.lastRunId}
                </Link>
              ),
          },
          { label: 'Created', value: fmtTimestamp(project.createdAt) },
        ]}
      />
      <div className="row">
        <Button
          size="sm"
          variant={active ? 'secondary' : 'primary'}
          icon="check"
          disabled={active}
          loading={activating}
          onClick={onActivate}
        >
          {active ? 'Active' : 'Set active'}
        </Button>
        <Button size="sm" icon="external" onClick={onOpen}>
          Open folder
        </Button>
        <Button size="sm" variant="ghost" icon="activity" aria-pressed={showing} onClick={onShowRuns}>
          {showing ? 'Hide runs' : 'View runs'}
        </Button>
        <Button size="sm" variant="ghost" icon="play" onClick={onNewRun}>
          New run
        </Button>
        <Button size="sm" variant="ghost" icon="edit" onClick={onRename}>
          Rename
        </Button>
        {project.status === 'archived' ? (
          <Button size="sm" variant="ghost" icon="trash" onClick={onUnregister}>
            Unregister
          </Button>
        ) : (
          <Button size="sm" variant="ghost" icon="layers" onClick={onArchive}>
            Archive
          </Button>
        )}
      </div>
    </Card>
  );
}

/**
 * Projects the app may write into. A project is a folder plus the metadata the control plane keeps about
 * its runs; creating one writes `.buildasaas/` and, when asked, runs `git init` — both are confirmed
 * before anything touches the disk.
 */
export function Projects(): ReactElement {
  const navigate = useNavigate();
  const { notify } = useToast();
  const projects = useProjects();
  const createProject = useCreateProject();
  const setActive = useSetActiveProject();
  const projectActions = useProjectActions();
  const promote = usePromoteRun();

  const [name, setName] = useState('');
  const [root, setRoot] = useState('');
  const [initGit, setInitGit] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<Project | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [archiveTarget, setArchiveTarget] = useState<Project | null>(null);
  const [unregisterTarget, setUnregisterTarget] = useState<Project | null>(null);
  const [promoteTarget, setPromoteTarget] = useState<{ projectId: string; runId: string } | null>(null);
  const [promotePreview, setPromotePreview] = useState<PromotionPreview | null>(null);
  const [promoteLoading, setPromoteLoading] = useState(false);
  const [promoteProblem, setPromoteProblem] = useState<string | null>(null);

  const selected = projects.data?.find((project) => project.id === selectedId) ?? null;
  const selectedRuns = useProjectRuns(selectedId);

  const chooseFolder = async (): Promise<void> => {
    setBrowsing(true);
    try {
      const picked = await window.harness.projects.chooseFolder();
      if (picked !== null) {
        setRoot(picked);
        setProblem(null);
      }
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBrowsing(false);
    }
  };

  const requestCreate = (event: FormEvent): void => {
    event.preventDefault();
    if (name.trim() === '') {
      setProblem('Give the project a name.');
      return;
    }
    if (root.trim() === '') {
      setProblem('Choose an empty folder for the project.');
      return;
    }
    setProblem(null);
    setConfirmOpen(true);
  };

  const confirmCreate = (): void => {
    createProject.mutate(
      { name: name.trim(), root: root.trim(), initGit },
      {
        onSuccess: (project) => {
          setConfirmOpen(false);
          setCreateOpen(false);
          setName('');
          setRoot('');
          setInitGit(false);
          setProblem(null);
          setSelectedId(project.id);
          notify({
            title: 'Project created',
            message: `${project.name} is ready at ${project.root}.`,
            tone: 'ok',
          });
          setActive.mutate(project.id, {
            onError: (error) => {
              notify({
                title: 'The project was created but could not be made active',
                message: errorMessage(error),
                tone: 'warn',
              });
            },
          });
        },
        onError: (error) => {
          setConfirmOpen(false);
          setProblem(errorMessage(error));
          notify({ title: 'The project could not be created', message: errorMessage(error), tone: 'danger' });
        },
      },
    );
  };

  const activate = (project: Project): void => {
    setActive.mutate(project.id, {
      onSuccess: () => {
        notify({ title: `${project.name} is active`, message: 'New runs will be recorded against it.' });
      },
      onError: (error) => {
        notify({ title: 'The project could not be made active', message: errorMessage(error), tone: 'danger' });
      },
    });
  };

  const openFolder = async (project: Project): Promise<void> => {
    setOpeningId(project.id);
    try {
      const path = await window.harness.projects.open(project.id);
      const failure = await window.harness.shell.openPath(path);
      if (failure !== '') {
        notify({ title: 'The folder could not be opened', message: failure, tone: 'danger' });
      }
    } catch (error) {
      notify({ title: 'The folder could not be opened', message: errorMessage(error), tone: 'danger' });
    } finally {
      setOpeningId(null);
    }
  };

  const openPromote = async (projectId: string, runId: string): Promise<void> => {
    setPromoteTarget({ projectId, runId });
    setPromotePreview(null);
    setPromoteProblem(null);
    setPromoteLoading(true);
    try {
      setPromotePreview(await window.harness.projects.previewPromotion(projectId, runId));
    } catch (error) {
      setPromoteProblem(errorMessage(error));
    } finally {
      setPromoteLoading(false);
    }
  };

  const submitPromote = (): void => {
    if (promoteTarget === null) {
      return;
    }
    promote.mutate(
      {
        projectId: promoteTarget.projectId,
        runId: promoteTarget.runId,
        overwrite: (promotePreview?.conflicts.length ?? 0) > 0,
      },
      {
        onSuccess: (result) => {
          setPromoteTarget(null);
          notify({
            title: 'Run promoted',
            message: `${String(result.written.length)} file(s) written${result.commit === null ? '' : `; commit ${result.commit}`}.`,
            tone: 'ok',
          });
          void selectedRuns.refetch();
          void projects.refetch();
        },
        onError: (error) =>
          notify({ title: 'The run was not promoted', message: errorMessage(error), tone: 'danger' }),
      },
    );
  };

  return (
    <Page
      title="Projects"
      description="A project is a folder the control plane may write into. Runs are promoted into it only when you ask."
      actions={
        <>
          <Button variant="primary" icon="plus" onClick={() => setCreateOpen(true)}>
            New project
          </Button>
          <Button
            icon="refresh"
            onClick={() => {
              void projects.refetch();
              void selectedRuns.refetch();
            }}
          >
            Refresh
          </Button>
        </>
      }
    >
      <Section
        title="Registered projects"
        description="Only one project is active at a time; the active project is the default for a new run."
      >
        {projects.isPending ? (
          <Skeleton lines={5} label="Loading projects" />
        ) : projects.isError ? (
          <ErrorState
            title="Projects could not be read"
            message={errorMessage(projects.error)}
            onRetry={() => {
              void projects.refetch();
            }}
          />
        ) : projects.data === undefined || projects.data.length === 0 ? (
          <EmptyState
            icon="folder"
            title="No projects yet"
            body="Create the first project: choose an empty folder and give it a name."
            actions={
              <Button variant="primary" icon="plus" onClick={() => setCreateOpen(true)}>
                New project
              </Button>
            }
          />
        ) : (
          <div className="stack">
            {projects.data.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                activating={setActive.isPending && setActive.variables === project.id}
                showing={selectedId === project.id}
                onActivate={() => activate(project)}
                onOpen={() => void openFolder(project)}
                onShowRuns={() => setSelectedId(selectedId === project.id ? null : project.id)}
                onNewRun={() => void navigate(`/runs/new?project=${encodeURIComponent(project.id)}`)}
                onRename={() => {
                  setRenameTarget(project);
                  setRenameValue(project.name);
                }}
                onArchive={() => setArchiveTarget(project)}
                onUnregister={() => setUnregisterTarget(project)}
              />
            ))}
          </div>
        )}
        {openingId === null ? null : <p className="muted small">Opening the folder…</p>}
      </Section>

      {selectedId === null ? null : (
        <Section
          title={selected === null ? 'Project runs' : `Runs for ${selected.name}`}
          description="The runs this app recorded for the project, newest first."
          actions={
            <Button
              size="sm"
              variant="ghost"
              icon="play"
              onClick={() => void navigate(`/runs/new?project=${encodeURIComponent(selectedId)}`)}
            >
              New run
            </Button>
          }
        >
          {selectedRuns.isPending ? (
            <Skeleton lines={4} label="Loading project runs" />
          ) : selectedRuns.isError ? (
            <ErrorState
              title="The project's runs could not be read"
              message={errorMessage(selectedRuns.error)}
              onRetry={() => {
                void selectedRuns.refetch();
              }}
            />
          ) : selectedRuns.data === undefined || selectedRuns.data.length === 0 ? (
            <EmptyState
              icon="activity"
              title="No runs for this project yet"
              body="A run started with this project selected is recorded here with its mode, state and criticality."
              actions={
                <Button
                  icon="play"
                  variant="primary"
                  onClick={() => void navigate(`/runs/new?project=${encodeURIComponent(selectedId)}`)}
                >
                  Start a run
                </Button>
              }
            />
          ) : (
            <div className="table-wrap" tabIndex={0}>
              <table>
                <caption className="visually-hidden">
                  {selected === null ? 'Project runs' : `Runs recorded for ${selected.name}`}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Run</th>
                    <th scope="col">Mode</th>
                    <th scope="col">Status</th>
                    <th scope="col">Criticality</th>
                    <th scope="col">Created</th>
                    <th scope="col">Promoted</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedRuns.data.map((run) => (
                    <tr key={run.runId}>
                      <td>
                        <Link className="mono" to={`/runs/${encodeURIComponent(run.runId)}`}>
                          {run.runId}
                        </Link>
                      </td>
                      <td>{run.mode}</td>
                      <td>
                        {run.status === null ? (
                          <span className="muted">unknown</span>
                        ) : (
                          <RunStatusChip status={run.status} />
                        )}
                      </td>
                      <td>
                        {run.criticality === null ? (
                          <span className="muted">not assessed</span>
                        ) : (
                          <Chip
                            tone={
                              run.criticality.level === 'critical'
                                ? 'danger'
                                : run.criticality.level === 'elevated'
                                  ? 'warn'
                                  : 'ok'
                            }
                          >
                            {run.criticality.level}
                          </Chip>
                        )}
                      </td>
                      <td>{fmtTimestamp(run.createdAt)}</td>
                      <td>{run.promotedAt === null ? <span className="muted">never</span> : fmtTimestamp(run.promotedAt)}</td>
                      <td>
                        {run.status === 'succeeded' ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon="external"
                            onClick={() => void openPromote(run.projectId, run.runId)}
                          >
                            Promote…
                          </Button>
                        ) : (
                          <span className="muted small" title="Only a succeeded run can be promoted">
                            —
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {selected === null || selected.status === 'active' ? null : (
            <InlineNote tone="info">
              This project is not active. Set it active to make it the default for new runs.
            </InlineNote>
          )}
        </Section>
      )}

      <Dialog
        open={createOpen}
        title="New project"
        description="The folder must be empty. Creating writes a .buildasaas folder and, optionally, initialises git."
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              icon="plus"
              type="submit"
              form="new-project-form"
              loading={createProject.isPending}
            >
              Create project…
            </Button>
          </>
        }
      >
        <form id="new-project-form" className="stack" onSubmit={requestCreate}>
          <Field label="Name" hint="Shown in run headers and the project list.">
            {(props) => (
              <Input
                {...props}
                value={name}
                placeholder="invoicing-app"
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label="Folder" hint="Chosen with the native picker; the app writes only inside this folder.">
            {(props) => (
              <div className="input-row">
                <Input {...props} value={root} readOnly placeholder="Choose an empty folder…" title={root} />
                <Button size="sm" icon="folder" loading={browsing} onClick={() => void chooseFolder()}>
                  Browse…
                </Button>
              </div>
            )}
          </Field>
          <label className="check">
            <input type="checkbox" checked={initGit} onChange={(event) => setInitGit(event.target.checked)} />
            Initialise a git repository in the folder
          </label>
          {root === '' ? null : <p className="muted small">Writes to {shortPath(root, 64)}</p>}
          {problem !== null ? (
            <p className="error-text" role="alert">
              {problem}
            </p>
          ) : null}
        </form>
      </Dialog>

      <Dialog
        open={renameTarget !== null}
        title="Rename project"
        description="The name is this app's label; the folder and its runs do not change."
        onClose={() => setRenameTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={projectActions.rename.isPending}
              disabled={renameValue.trim() === ''}
              onClick={() => {
                if (renameTarget === null) return;
                projectActions.rename.mutate(
                  { projectId: renameTarget.id, name: renameValue },
                  {
                    onSuccess: (updated) => {
                      setRenameTarget(null);
                      notify({ title: 'Project renamed', message: updated.name, tone: 'ok' });
                    },
                    onError: (error) =>
                      notify({ title: 'Rename failed', message: errorMessage(error), tone: 'danger' }),
                  },
                );
              }}
            >
              Save name
            </Button>
          </>
        }
      >
        <Field label="Name">
          {(props) => (
            <Input {...props} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} />
          )}
        </Field>
      </Dialog>

      <ConfirmDialog
        open={archiveTarget !== null}
        title="Archive this project?"
        description="It stays registered and its runs remain; it just leaves the active rotation."
        confirmLabel="Archive project"
        busy={projectActions.archive.isPending}
        onClose={() => setArchiveTarget(null)}
        onConfirm={() => {
          if (archiveTarget === null) return;
          projectActions.archive.mutate(archiveTarget.id, {
            onSuccess: () => {
              setArchiveTarget(null);
              notify({ title: 'Project archived', tone: 'ok' });
            },
            onError: (error) =>
              notify({ title: 'Archive failed', message: errorMessage(error), tone: 'danger' }),
          });
        }}
      >
        <p className="muted small">{archiveTarget?.name}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={unregisterTarget !== null}
        title="Unregister this project?"
        description="The app forgets the project and its run records. Nothing inside the folder is deleted."
        confirmLabel="Unregister"
        busy={projectActions.unregister.isPending}
        onClose={() => setUnregisterTarget(null)}
        onConfirm={() => {
          if (unregisterTarget === null) return;
          projectActions.unregister.mutate(unregisterTarget.id, {
            onSuccess: () => {
              setSelectedId((current) => (current === unregisterTarget.id ? null : current));
              setUnregisterTarget(null);
              notify({ title: 'Project unregistered', tone: 'ok' });
            },
            onError: (error) =>
              notify({ title: 'Unregister failed', message: errorMessage(error), tone: 'danger' }),
          });
        }}
      >
        <p className="muted small">{unregisterTarget?.root}</p>
      </ConfirmDialog>

      <Dialog
        open={promoteTarget !== null}
        title="Promote this run?"
        description="The run workspace is copied into the project root; overwritten files are backed up first."
        onClose={() => setPromoteTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPromoteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={promote.isPending}
              disabled={promoteLoading || promotePreview === null || promotePreview.blocked !== null || promotePreview.files.length === 0}
              onClick={submitPromote}
            >
              Promote {promotePreview === null ? '' : `${String(promotePreview.files.length)} file(s)`}
            </Button>
          </>
        }
      >
        {promoteLoading ? (
          <Skeleton lines={3} label="Reading the promotion preview" />
        ) : promoteProblem !== null ? (
          <p className="error-text" role="alert">
            {promoteProblem}
          </p>
        ) : promotePreview === null ? null : promotePreview.blocked !== null ? (
          <InlineNote tone="warn">{promotePreview.blocked}</InlineNote>
        ) : (
          <div className="stack">
            <KeyValue
              items={[
                { label: 'Files', value: promotePreview.files.length },
                { label: 'Overwrites', value: promotePreview.conflicts.length },
                { label: 'Unchanged', value: promotePreview.unchanged.length },
              ]}
            />
            {promotePreview.conflicts.length > 0 ? (
              <InlineNote tone="warn">
                These files differ and are backed up before being replaced:{' '}
                <span className="mono">{promotePreview.conflicts.slice(0, 8).join(', ')}</span>
                {promotePreview.conflicts.length > 8 ? '…' : ''}
              </InlineNote>
            ) : null}
          </div>
        )}
      </Dialog>

      <Dialog
        open={confirmOpen}
        title="Create this project?"
        description="Nothing is written until you confirm. The folder must be empty."
        onClose={() => setConfirmOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              icon="plus"
              loading={createProject.isPending}
              onClick={confirmCreate}
            >
              Create project
            </Button>
          </>
        }
      >
        <KeyValue
          items={[
            { label: 'Name', value: name.trim() === '' ? <span className="muted">not given</span> : name.trim() },
            { label: 'Folder', value: <PathText path={root} max={72} /> },
            { label: 'Git', value: initGit ? 'initialise a repository' : 'leave as is' },
            {
              label: 'Writes',
              value: (
                <span className="small">
                  A <span className="mono">.buildasaas</span> folder inside {shortPath(root, 40)}
                  {initGit ? ', and a git repository' : ''}
                </span>
              ),
            },
          ]}
        />
      </Dialog>
    </Page>
  );
}
