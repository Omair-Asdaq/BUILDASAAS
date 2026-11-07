import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import type { ServiceStatus } from '../../shared/ipc.js';
import { useServiceActions, useServiceStatus } from '../control/hooks.js';
import { errorMessage } from '../screens/control/control-kit.js';
import { fmtDate } from '../format.js';
import { Button, Chip, useToast } from './ui.js';
import { Icon } from './icons.js';

const PHASE_TONE = {
  running: 'ok',
  available: 'ok',
  starting: 'info',
  stopped: 'neutral',
  unknown: 'neutral',
  missing: 'warn',
  error: 'danger',
} as const;

function StackRow({ label, phase, detail }: { label: string; phase: string; detail?: string | null }): ReactElement {
  const tone = PHASE_TONE[phase as keyof typeof PHASE_TONE] ?? 'neutral';
  return (
    <div className="stack-row">
      <span className="stack-row-label">{label}</span>
      <Chip tone={tone}>{phase}</Chip>
      {detail !== undefined && detail !== null && detail !== '' ? (
        <span className="stack-row-detail">{detail}</span>
      ) : null}
    </div>
  );
}

/**
 * The top-bar service pill opens this popover. Every control here maps to a real main-process action;
 * a failure is reported with the message main sent, and a success is reported only after the action
 * resolved with a usable state.
 */
export function ServicePopover({ status }: { status: ServiceStatus | null }): ReactElement {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const services = useServiceActions();
  const current = useServiceStatus();
  const { notify } = useToast();
  const navigate = useNavigate();
  const live = current ?? status;

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent): void => {
      if (host.current !== null && event.target instanceof Node && !host.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const tone =
    live === null
      ? 'warn'
      : live.api === 'running' && live.worker === 'running'
        ? 'ok'
        : live.api === 'error' || live.worker === 'error'
          ? 'danger'
          : 'warn';
  const label =
    live === null
      ? 'checking stack'
      : live.api === 'running' && live.worker === 'running'
        ? 'stack live'
        : live.api === 'running'
          ? `API live · worker ${live.worker}`
          : `API ${live.api}`;

  const action = (
    title: string,
    run: () => Promise<unknown>,
    success: string,
  ): (() => void) => {
    return () => {
      void (async () => {
        try {
          await run();
          notify({ title: success, tone: 'ok' });
        } catch (error) {
          notify({ title: `${title} failed`, message: errorMessage(error), tone: 'danger' });
        }
      })();
    };
  };

  return (
    <div className="service-pill-wrap" ref={host}>
      <button
        type="button"
        className={`service-pill ${tone}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
        title={live?.detail ?? 'Local stack controls'}
      >
        <span className={`dot ${tone === 'ok' ? 'ok' : tone === 'danger' ? 'danger' : ''}`} />
        <span>{label}</span>
        <Icon name="chevron-down" size={13} />
      </button>
      {open ? (
        <div className="service-popover" role="dialog" aria-label="Local stack">
          <div className="service-popover-head">
            <div className="stack tight">
              <strong>Local stack</strong>
              <span className="muted small">
                {live === null ? 'No status yet' : `Last change ${fmtDate(live.updatedAt)}`}
              </span>
            </div>
            <Button size="sm" variant="ghost" icon="terminal" onClick={() => {
              setOpen(false);
              void navigate('/settings?tab=services');
            }}>
              Settings
            </Button>
          </div>
          <div className="stack-rows">
            <StackRow label="Docker" phase={live?.docker ?? 'unknown'} />
            <StackRow label="API" phase={live?.api ?? 'stopped'} detail={live?.apiUrl ?? null} />
            <StackRow label="Worker" phase={live?.worker ?? 'stopped'} detail={live?.projectId === null || live?.projectId === undefined ? null : 'project bound'} />
          </div>
          {live?.detail !== null && live?.detail !== undefined ? (
            <p className="service-popover-detail">{live.detail}</p>
          ) : null}
          <div className="service-popover-actions">
            <Button size="sm" variant="primary" icon="play" loading={services.start.isPending} onClick={action('Start stack', () => services.start.mutateAsync(), 'Local stack started')}>
              Start stack
            </Button>
            <Button size="sm" icon="stop" loading={services.stop.isPending} onClick={action('Stop stack', () => services.stop.mutateAsync(), 'API and worker stopped')}>
              Stop API + worker
            </Button>
            <Button size="sm" icon="refresh" loading={services.restart.isPending} onClick={action('Restart all', () => services.restart.mutateAsync(), 'Local stack restarted')}>
              Restart all
            </Button>
            <Button size="sm" icon="shield" loading={services.restartWorker.isPending} onClick={action('Restart worker', () => services.restartWorker.mutateAsync(), 'Worker restarted')}>
              Restart worker
            </Button>
            <Button
              size="sm"
              icon="stop"
              disabled={live?.worker !== 'running'}
              loading={services.stopWorker.isPending}
              onClick={action('Stop worker', () => services.stopWorker.mutateAsync(), 'Worker stopped; the API is unchanged')}
            >
              Stop worker
            </Button>
            <Button size="sm" icon="activity" loading={services.startDocker.isPending} onClick={action('Start Docker', () => services.startDocker.mutateAsync(), 'Docker engine is running')}>
              Start Docker
            </Button>
            <Button size="sm" icon="external" onClick={action('Open Docker dashboard', () => services.openDocker.mutateAsync(), 'Docker dashboard opened')}>
              Docker dashboard
            </Button>
            <Button size="sm" icon="database" loading={services.stopContainers.isPending} onClick={action('Stop containers', () => services.stopContainers.mutateAsync(), 'Compose containers stopped')}>
              Stop containers
            </Button>
            <Button size="sm" icon="file" onClick={action('Open compose file', () => services.openCompose.mutateAsync(), 'Compose file opened')}>
              Compose file
            </Button>
            <Button size="sm" icon="play" loading={services.rebuildBackend.isPending} onClick={action('Rebuild backend', () => services.rebuildBackend.mutateAsync(), 'Backend rebuilt; restart the stack to use it')}>
              Rebuild backend
            </Button>
            <Button size="sm" icon="terminal" onClick={() => {
              setOpen(false);
              void navigate('/settings?tab=services');
            }}>
              Service log
            </Button>
          </div>
          <p className="muted small service-popover-note">
            “Stop API + worker” leaves Postgres/Redis running; “Stop containers” leaves the API and worker
            alone. Docker/engine guidance appears here when a start fails.
          </p>
        </div>
      ) : null}
    </div>
  );
}
