import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';

import { useCli, useRepo, useSaveSettings, useSettings } from '../hooks.js';
import type { Theme } from '../../shared/ipc.js';
import { Icon } from './icons.js';
import type { IconName } from './icons.js';
import { useToast } from './ui.js';

interface Action {
  id: string;
  label: string;
  hint: string;
  group: string;
  icon: IconName;
  run: () => void | Promise<void>;
}

const NEXT_THEME: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }): ReactElement | null {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const settings = useSettings();
  const save = useSaveSettings();
  const repo = useRepo();
  const cli = useCli();
  const { notify } = useToast();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
      previousFocus.current?.focus();
    };
  }, [open]);

  const actions = useMemo<Action[]>(() => {
    const go = (path: string) => () => {
      void navigate(path);
      onClose();
    };
    const serviceRun = async (
      title: string,
      run: () => Promise<unknown>,
      success: string,
    ): Promise<void> => {
      try {
        await run();
        notify({ title: success, tone: 'ok' });
      } catch (error) {
        notify({
          title: `${title} failed`,
          message: error instanceof Error ? error.message : String(error),
          tone: 'danger',
        });
      }
      onClose();
    };
    return [
      { id: 'go-dashboard', label: 'Overview', hint: 'Services, active project and the latest run', group: 'Go to', icon: 'grid', run: go('/') },
      { id: 'go-projects', label: 'Projects', hint: 'Choose a folder, switch projects and promote runs', group: 'Go to', icon: 'folder', run: go('/projects') },
      { id: 'go-runs', label: 'Runs', hint: 'Every recorded run, filtered by status', group: 'Go to', icon: 'play', run: go('/runs') },
      { id: 'go-new-run', label: 'New run', hint: 'Task, research or product run in the active project', group: 'Go to', icon: 'plus', run: go('/runs/new') },
      { id: 'go-approvals', label: 'Approvals', hint: 'Human gates and gate history', group: 'Go to', icon: 'check', run: go('/approvals') },
      { id: 'go-alerts', label: 'Alerts', hint: 'Raised alerts and acknowledgements', group: 'Go to', icon: 'alert', run: go('/alerts') },
      { id: 'go-costs', label: 'Costs', hint: 'Caps, budgets, prices and measured spend', group: 'Go to', icon: 'database', run: go('/costs') },
      { id: 'go-reference', label: 'Reference', hint: 'Endpoints, ADRs and live gate decisions', group: 'Go to', icon: 'book', run: go('/reference') },
      { id: 'go-orchestrator', label: 'Orchestrator', hint: 'Tool-driven chat over runs, artifacts and decisions', group: 'Go to', icon: 'sparkles', run: go('/orchestrator') },
      { id: 'go-kill-switch', label: 'Kill switch', hint: 'Stop the engine globally or by product/agent', group: 'Go to', icon: 'shield', run: go('/kill-switch') },
      { id: 'go-settings', label: 'Control settings', hint: 'Services, providers, keys, agent path, costs and policy', group: 'Go to', icon: 'settings', run: go('/settings') },
      { id: 'go-harness', label: 'Harness lab · Components', hint: 'Inspect and validate the eight components', group: 'Harness lab', icon: 'layers', run: go('/harness') },
      { id: 'go-compose', label: 'Compose', hint: 'Compose the edits the probes support', group: 'Harness lab', icon: 'wand', run: go('/compose') },
      { id: 'go-library', label: 'Experience library', hint: 'Adopted harnesses and task selection', group: 'Harness lab', icon: 'book', run: go('/library') },
      { id: 'go-observability', label: 'Benchmark results', hint: 'Metrics, failures and stage time from benchmark/.out', group: 'Harness lab', icon: 'activity', run: go('/benchmark') },
      { id: 'go-console', label: 'Harness console', hint: 'Run safe harness commands with live output', group: 'Harness lab', icon: 'terminal', run: go('/console') },
      { id: 'go-about', label: 'About and shortcuts', hint: 'What this app reads and how to use it', group: 'Help', icon: 'info', run: go('/about') },
      {
        id: 'service-start',
        label: 'Start the local stack',
        hint: 'Docker Postgres/Redis, the API and the worker',
        group: 'Services',
        icon: 'play',
        run: async () => {
          await serviceRun('Start the local stack', () => window.harness.services.start(), 'Local stack started');
        },
      },
      {
        id: 'service-stop',
        label: 'Stop the API and worker',
        hint: 'Leaves Postgres/Redis containers running',
        group: 'Services',
        icon: 'stop',
        run: async () => {
          await serviceRun('Stop the API and worker', () => window.harness.services.stop(), 'API and worker stopped');
        },
      },
      {
        id: 'service-restart',
        label: 'Restart the local stack',
        hint: 'Stop, wait for the port, then start again',
        group: 'Services',
        icon: 'refresh',
        run: async () => {
          await serviceRun('Restart the local stack', () => window.harness.services.restart(), 'Local stack restarted');
        },
      },
      {
        id: 'service-stop-worker',
        label: 'Stop the worker',
        hint: 'Leaves the API and Postgres/Redis running',
        group: 'Services',
        icon: 'stop',
        run: async () => {
          await serviceRun('Stop the worker', () => window.harness.services.stopWorker(), 'Worker stopped; the API is unchanged');
        },
      },
      {
        id: 'service-start-docker',
        label: 'Start Docker Desktop',
        hint: 'Launches the engine and waits for `docker info`',
        group: 'Services',
        icon: 'activity',
        run: async () => {
          await serviceRun('Start Docker Desktop', () => window.harness.services.startDocker(), 'Docker engine is running');
        },
      },
      {
        id: 'service-open-docker',
        label: 'Open the Docker dashboard',
        hint: 'The desktop app or `docker desktop`',
        group: 'Services',
        icon: 'external',
        run: async () => {
          await serviceRun('Open the Docker dashboard', () => window.harness.services.openDockerDashboard(), 'Docker dashboard opened');
        },
      },
      {
        id: 'service-stop-containers',
        label: 'Stop the Compose containers',
        hint: 'Postgres/Redis only; the API and worker stay up',
        group: 'Services',
        icon: 'database',
        run: async () => {
          await serviceRun('Stop the Compose containers', () => window.harness.services.stopContainers(), 'Compose containers stopped');
        },
      },
      {
        id: 'service-rebuild',
        label: 'Rebuild the backend',
        hint: 'Build the API/worker bundle now, with the build log',
        group: 'Services',
        icon: 'play',
        run: async () => {
          await serviceRun('Rebuild the backend', () => window.harness.services.rebuildBackend(), 'Backend rebuilt; restart the stack to use it');
        },
      },
      {
        id: 'refresh',
        label: 'Refresh data',
        hint: 'Reload settings, repository, harness and results',
        group: 'Actions',
        icon: 'refresh',
        run: () => {
          void queryClient.invalidateQueries();
          notify({ title: 'Refreshing data' });
          onClose();
        },
      },
      {
        id: 'theme',
        label: 'Cycle theme',
        hint: `Current: ${settings.data?.theme ?? 'system'}`,
        group: 'Actions',
        icon: 'sun',
        run: () => {
          const current = settings.data?.theme ?? 'system';
          save.mutate({ theme: NEXT_THEME[current] });
          notify({ title: `Theme: ${NEXT_THEME[current]}` });
          onClose();
        },
      },
      {
        id: 'self-test',
        label: 'Run harness self-test',
        hint: '61 checks; takes several minutes',
        group: 'Actions',
        icon: 'play',
        run: async () => {
          try {
            await cli.start({ command: 'self-test' });
            void navigate('/console');
            onClose();
          } catch (error) {
            notify({
              title: 'Could not start the self-test',
              message: error instanceof Error ? error.message : String(error),
              tone: 'danger',
            });
          }
        },
      },
      {
        id: 'open-repo',
        label: 'Open repository folder',
        hint: repo.data?.root ?? 'No repository selected',
        group: 'Actions',
        icon: 'folder',
        run: async () => {
          if (repo.data === undefined) {
            notify({ title: 'No repository selected', tone: 'warn' });
            return;
          }
          const error = await window.harness.shell.openPath(repo.data.root);
          if (error !== '') {
            notify({ title: 'Could not open the folder', message: error, tone: 'danger' });
          }
          onClose();
        },
      },
    ];
  }, [cli, navigate, notify, onClose, queryClient, repo.data, save, settings.data?.theme]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') {
      return actions;
    }
    return actions.filter((action) =>
      `${action.label} ${action.hint} ${action.group}`.toLowerCase().includes(needle),
    );
  }, [actions, query]);

  useEffect(() => {
    setIndex((current) => Math.min(current, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  if (!open) {
    return null;
  }

  const choose = (action: Action | undefined): void => {
    if (action === undefined) {
      return;
    }
    void action.run();
  };

  return createPortal(
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-input-row">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            placeholder="Search screens and actions…"
            aria-label="Search commands"
            aria-controls="palette-list"
            aria-activedescendant={filtered[index] === undefined ? undefined : `palette-${filtered[index].id}`}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                setIndex((current) => Math.min(current + 1, filtered.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setIndex((current) => Math.max(current - 1, 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                choose(filtered[index]);
              }
            }}
          />
          <kbd className="kbd">Esc</kbd>
        </div>
        <div className="palette-list" id="palette-list" role="listbox" aria-label="Commands">
          {filtered.length === 0 ? (
            <p className="palette-empty">No command matches “{query}”.</p>
          ) : (
            filtered.map((action, position) => (
              <div
                key={action.id}
                id={`palette-${action.id}`}
                role="option"
                aria-selected={position === index}
                className={`palette-item${position === index ? ' active' : ''}`}
                onMouseEnter={() => setIndex(position)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(action);
                }}
              >
                <span className="palette-icon">
                  <Icon name={action.icon} size={17} />
                </span>
                <span className="palette-copy">
                  <strong>{action.label}</strong>
                  <span>{action.hint}</span>
                </span>
                <span className="palette-group">{action.group}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
