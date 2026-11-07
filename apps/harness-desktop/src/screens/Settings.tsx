import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import type { Settings as SettingsValue, Theme } from '../../shared/ipc.js';
import {
  Button,
  Chip,
  ErrorState,
  Field,
  InlineNote,
  Input,
  Page,
  Section,
  Select,
  Skeleton,
  useToast,
} from '../components/ui.js';
import { shortPath } from '../format.js';
import { useAppInfo, useRepo, useSaveSettings, useSettings } from '../hooks.js';

function PathRow({
  label,
  value,
  kind,
  onPick,
  onClear,
}: {
  label: string;
  value: string | null;
  kind: 'dir' | 'file';
  onPick: () => void;
  onClear: () => void;
}): ReactElement {
  return (
    <Field label={label}>
      {(props) => (
        <>
          <div className="input-row">
            <Input {...props} value={value ?? ''} readOnly placeholder="not set" />
            <Button size="sm" icon="folder" onClick={onPick}>
              Browse
            </Button>
            <Button size="sm" variant="ghost" disabled={value === null} onClick={onClear}>
              Clear
            </Button>
          </div>
          {value === null ? null : (
            <p className="path-line" title={value}>
              {shortPath(value, 92)} {kind === 'file' ? '(file)' : ''}
            </p>
          )}
        </>
      )}
    </Field>
  );
}

export function Settings(): ReactElement {
  const settings = useSettings();
  const save = useSaveSettings();
  const repo = useRepo();
  const info = useAppInfo();
  const navigate = useNavigate();
  const { notify } = useToast();
  const [form, setForm] = useState<SettingsValue | null>(null);

  useEffect(() => {
    if (settings.data !== undefined && form === null) {
      setForm(settings.data);
    }
  }, [settings.data, form]);

  if (settings.isPending) {
    return (
      <Page title="Settings" description="Repository, paths, theme and accessibility.">
        <Skeleton lines={8} label="Loading settings" />
      </Page>
    );
  }
  if (settings.isError || form === null) {
    return (
      <Page title="Settings" description="Repository, paths, theme and accessibility.">
        <ErrorState
          title="Settings could not be loaded"
          message={
            settings.isError
              ? settings.error instanceof Error
                ? settings.error.message
                : String(settings.error)
              : 'No settings were returned.'
          }
          onRetry={() => {
            void settings.refetch();
          }}
        />
      </Page>
    );
  }

  const update = <K extends keyof SettingsValue>(key: K, value: SettingsValue[K]): void => {
    setForm((current) => (current === null ? current : { ...current, [key]: value }));
  };

  const chooseRepo = async (): Promise<void> => {
    const picked = await window.harness.dialog.directory('Choose the BUILDASAAS repository');
    if (picked === null) {
      return;
    }
    try {
      const snapshot = await window.harness.repo.validate(picked);
      update('repoRoot', snapshot.root);
      setForm((current) =>
        current === null
          ? current
          : {
              ...current,
              repoRoot: snapshot.root,
              harnessDir: null,
              resultsDir: null,
              libraryFile: null,
            },
      );
      notify({ title: 'Repository validated', message: snapshot.root });
    } catch (caught) {
      notify({
        title: 'That folder is not a BUILDASAAS checkout',
        message: caught instanceof Error ? caught.message : String(caught),
        tone: 'danger',
      });
    }
  };

  const chooseDir = async (key: 'harnessDir' | 'resultsDir'): Promise<void> => {
    const picked = await window.harness.dialog.directory(`Choose ${key === 'harnessDir' ? 'the harness' : 'the results'} folder`);
    if (picked !== null) {
      update(key, picked);
    }
  };

  const chooseLibrary = async (): Promise<void> => {
    const picked = await window.harness.dialog.file('Choose the experience library', [
      { name: 'JSON', extensions: ['json'] },
    ]);
    if (picked !== null) {
      update('libraryFile', picked);
    }
  };

  const saveNow = (): void => {
    if (form.repoRoot === null) {
      notify({ title: 'Choose a repository first', tone: 'warn' });
      return;
    }
    save.mutate(
      { ...form, onboardingDone: true },
      {
        onSuccess: (saved) => {
          setForm(saved);
          notify({ title: 'Settings saved' });
          void repo.refetch();
        },
        onError: (caught) => {
          notify({
            title: 'Settings were not saved',
            message: caught instanceof Error ? caught.message : String(caught),
            tone: 'danger',
          });
        },
      },
    );
  };

  return (
    <Page
      eyebrow="Local configuration"
      title="Settings"
      description="Only the folders you pick are readable. No token, credential or telemetry setting lives here."
      actions={
        <>
          <Button icon="refresh" onClick={() => void repo.refetch()}>
            Re-check environment
          </Button>
          <Button icon="check" variant="primary" loading={save.isPending} onClick={saveNow}>
            Save settings
          </Button>
        </>
      }
    >
      <div className="grid-2">
        <Section title="Repository" description="The checkout this app reads. Pick it through the folder chooser.">
          <PathRow
            label="Repository root"
            value={form.repoRoot}
            kind="dir"
            onPick={() => void chooseRepo()}
            onClear={() => {
              update('repoRoot', null);
              setForm((current) =>
                current === null
                  ? current
                  : { ...current, repoRoot: null, harnessDir: null, resultsDir: null, libraryFile: null },
              );
            }}
          />
          <div className="row">
            <Chip
              tone={repo.data?.dirty === true ? 'warn' : 'ok'}
              icon={repo.data?.dirty === true ? 'alert' : 'check'}
            >
              {repo.data === undefined
                ? 'not checked'
                : repo.data.dirty
                  ? 'dirty tree'
                  : 'clean tree'}
            </Chip>
            <span className="muted small">
              {repo.data === undefined
                ? 'Choose a repository to check it.'
                : `${repo.data.branch ?? 'no branch'} · ${repo.data.commit ?? 'no commit'} · ${repo.data.packageManager ?? 'package manager unknown'}`}
            </span>
          </div>
        </Section>

        <Section title="Paths" description="Remembered between launches. An unset path is simply not offered.">
          <p className="muted small">Choose paths through the picker; the app does not read a path you type.</p>
          <PathRow
            label="Harness folder"
            value={form.harnessDir}
            kind="dir"
            onPick={() => void chooseDir('harnessDir')}
            onClear={() => update('harnessDir', null)}
          />
          <PathRow
            label="Results folder"
            value={form.resultsDir}
            kind="dir"
            onPick={() => void chooseDir('resultsDir')}
            onClear={() => update('resultsDir', null)}
          />
          <PathRow
            label="Experience library"
            value={form.libraryFile}
            kind="file"
            onPick={() => void chooseLibrary()}
            onClear={() => update('libraryFile', null)}
          />
          <p className="muted small">
            The default results folder is <code>benchmark/.out</code> when none is set.
          </p>
        </Section>
      </div>

      <div className="grid-2">
        <Section title="Appearance" description="The theme can follow the operating system.">
          <Field label="Theme">
            {(props) => (
              <Select
                {...props}
                value={form.theme}
                onChange={(event) => update('theme', event.target.value as Theme)}
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </Select>
            )}
          </Field>
          <label className="check">
            <input
              type="checkbox"
              checked={form.reduceMotion}
              onChange={(event) => update('reduceMotion', event.target.checked)}
            />
            Reduce motion
          </label>
          <p className="muted small">
            The setting also respects the operating system's reduced-motion preference.
          </p>
        </Section>

        <Section title="Onboarding">
          <p className="muted small">
            Reset the first-run checklist if the repository moved. This does not delete any files.
          </p>
          <div className="row">
            <Button
              variant="ghost"
              onClick={() => {
                save.mutate(
                  { onboardingDone: false },
                  {
                    onSuccess: () => {
                      notify({ title: 'Onboarding will show again' });
                      void navigate('/onboarding');
                    },
                  },
                );
              }}
            >
              Show onboarding again
            </Button>
          </div>
        </Section>
      </div>

      {save.isError ? (
        <InlineNote tone="danger">
          {save.error instanceof Error ? save.error.message : String(save.error)}
        </InlineNote>
      ) : null}

      <Section title="About this build">
        <dl className="meta">
          <div>
            <dt>App</dt>
            <dd>{info.data?.name ?? 'BUILDASAAS'}</dd>
          </div>
          <div>
            <dt>Version</dt>
            <dd>{info.data?.version ?? '0.1.0'}</dd>
          </div>
          <div>
            <dt>Electron</dt>
            <dd>{info.data?.electron ?? '—'}</dd>
          </div>
          <div>
            <dt>Chromium</dt>
            <dd>{info.data?.chrome ?? '—'}</dd>
          </div>
          <div>
            <dt>Node</dt>
            <dd>{info.data?.node ?? '—'}</dd>
          </div>
          <div>
            <dt>Platform</dt>
            <dd>{info.data?.platform ?? '—'}</dd>
          </div>
        </dl>
      </Section>
    </Page>
  );
}
