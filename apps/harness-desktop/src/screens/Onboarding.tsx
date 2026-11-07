import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import type { RepoSnapshot } from '../../shared/ipc.js';
import { Icon } from '../components/icons.js';
import { Button, Card, Chip, InlineNote, Skeleton, useToast } from '../components/ui.js';
import { useSaveSettings, useSettings } from '../hooks.js';

export function Onboarding({ onDone }: { onDone: () => void }): ReactElement {
  const settings = useSettings();
  const save = useSaveSettings();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const detected = useQuery({
    queryKey: ['repo-detect'],
    queryFn: () => window.harness.repo.detect(),
    retry: false,
  });
  const [candidate, setCandidate] = useState<RepoSnapshot | null>(null);
  const [path, setPath] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const snapshot = detected.data?.snapshot ?? null;
    if (snapshot !== null) {
      setCandidate(snapshot);
      setPath(snapshot.root);
    } else if (settings.data?.repoRoot !== null && settings.data?.repoRoot !== undefined) {
      setPath(settings.data.repoRoot);
    }
  }, [detected.data, settings.data?.repoRoot]);

  const validate = async (value: string): Promise<void> => {
    setChecking(true);
    setError(null);
    try {
      const snapshot = await window.harness.repo.validate(value);
      setCandidate(snapshot);
      setPath(snapshot.root);
    } catch (caught) {
      setCandidate(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setChecking(false);
    }
  };

  const choose = async (): Promise<void> => {
    const picked = await window.harness.dialog.directory('Choose the BUILDASAAS repository');
    if (picked !== null) {
      await validate(picked);
    }
  };

  const open = (): void => {
    if (candidate === null) {
      return;
    }
    save.mutate(
      { repoRoot: candidate.root, onboardingDone: true },
      {
        onSuccess: () => {
          void queryClient.invalidateQueries();
          onDone();
        },
        onError: (caught) => {
          notify({
            title: 'Could not save the repository',
            message: caught instanceof Error ? caught.message : String(caught),
            tone: 'danger',
          });
        },
      },
    );
  };

  const ready = candidate !== null;

  return (
    <main className="onboarding" id="main">
      <div className="onboarding-intro">
        <div className="brand large">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="command" size={26} />
          </span>
          <span>
            BUILDASAAS
            <small>A local control plane for the agentic mesh</small>
          </span>
        </div>
        <h1>Build a SaaS, watch every step.</h1>
        <p>
          Choose a project folder, run the research → spec → build → verify pipeline in the
          background, and inspect every plan, context selection, artifact, approval and model cost.
        </p>
        <ul className="onboarding-points">
          <li>
            <Icon name="folder" size={16} /> Choose a project folder; finished runs are promoted into
            it and committed to git.
          </li>
          <li>
            <Icon name="activity" size={16} /> The real API, worker, Postgres and Redis run locally —
            no web tab, no hidden simulation.
          </li>
          <li>
            <Icon name="shield" size={16} /> Keys stay in the OS keychain; approvals and the kill
            switch remain human-controlled.
          </li>
        </ul>
      </div>

      <Card className="onboarding-card">
        <div className="stepper" aria-label="Setup steps">
          <span className={candidate !== null ? 'step done' : 'step active'}>
            <span className="step-no">1</span> Repository
          </span>
          <span className={candidate !== null ? (ready ? 'step done' : 'step active') : 'step'}>
            <span className="step-no">2</span> Environment
          </span>
          <span className={ready ? 'step active' : 'step'}>
            <span className="step-no">3</span> Ready
          </span>
        </div>

        <section className="onboarding-section" aria-labelledby="setup-repo">
          <h2 id="setup-repo">Repository</h2>
          {detected.isPending ? (
            <Skeleton lines={2} label="Detecting the repository" />
          ) : (
            <p className="muted small">
              {detected.data?.snapshot !== null && detected.data?.snapshot !== undefined
                ? `Detected a BUILDASAAS checkout at ${detected.data.path}.`
                : `No checkout was detected automatically${detected.data?.reason === null || detected.data?.reason === undefined ? '' : ` (${detected.data.reason})`}.`}
            </p>
          )}
          <div className="row">
            <Button icon="folder" onClick={() => void choose()} loading={checking}>
              Choose repository…
            </Button>
            {path !== '' && candidate === null ? (
              <Button variant="ghost" onClick={() => void validate(path)}>
                Check this folder
              </Button>
            ) : null}
          </div>
          {path !== '' ? (
            <p className="path-line" title={path}>
              {path}
            </p>
          ) : null}
          {error !== null ? <InlineNote tone="danger">{error}</InlineNote> : null}
          {candidate !== null ? (
            <div className="setup-result">
              <Chip tone="ok" icon="check">
                {candidate.name}
              </Chip>
              <span className="muted small">
                {candidate.branch ?? 'no branch'} · {candidate.commit ?? 'no commit'} · Node{' '}
                {candidate.nodeVersion}
              </span>
            </div>
          ) : null}
        </section>

        <section className="onboarding-section" aria-labelledby="setup-env">
          <h2 id="setup-env">Environment</h2>
          <div className="setup-checks">
            <div className="setup-check">
              <Chip tone={candidate !== null ? 'ok' : 'neutral'} icon={candidate !== null ? 'check' : 'info'}>
                Repository
              </Chip>
              <span className="muted small">{candidate === null ? 'choose a checkout' : 'ready'}</span>
            </div>
            <div className="setup-check">
              <Chip tone="info" icon="info">
                Control plane
              </Chip>
              <span className="muted small">
                Start Docker/Postgres/Redis, the API and the worker from Overview after setup
              </span>
            </div>
            <div className="setup-check">
              <Chip tone={candidate?.benchmarkCli === true ? 'ok' : 'neutral'} icon={candidate?.benchmarkCli === true ? 'check' : 'info'}>
                Harness Lab
              </Chip>
              <span className="muted small">
                {candidate?.benchmarkCli === true
                  ? 'benchmark/dist/cli.js is present'
                  : 'optional — the harness commands build it when needed'}
              </span>
            </div>
          </div>
          <div className="row">
            <Button
              variant="ghost"
              onClick={() => {
                void detected.refetch();
              }}
            >
              Re-check
            </Button>
          </div>
        </section>

        <section className="onboarding-section" aria-labelledby="setup-ready">
          <h2 id="setup-ready">Ready</h2>
          <p className="muted small">
            {ready
              ? 'The checkout is ready. Start the local stack from Overview, create a project, then start a run. Every path can be changed in Settings.'
              : 'Choose the BUILDASAAS checkout to continue.'}
          </p>
          <div className="row">
            <Button
              variant="primary"
              icon="play"
              disabled={candidate === null}
              loading={save.isPending}
              onClick={open}
            >
              Enter BUILDASAAS
            </Button>
            <Button variant="ghost" onClick={() => void navigate('/about')}>
              About and shortcuts
            </Button>
          </div>
          {save.isError ? (
            <InlineNote tone="danger">
              {save.error instanceof Error ? save.error.message : String(save.error)}
            </InlineNote>
          ) : null}
        </section>
      </Card>
    </main>
  );
}
