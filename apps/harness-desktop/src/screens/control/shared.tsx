import type { ReactElement } from 'react';

import type { RunStatus } from '@buildasaas/contracts';

import { Button, Chip } from '../../components/ui.js';
import type { RunUsage } from '../../control/telemetry.js';
import { fmtDate, fmtNumber, fmtUsd, operatorMessage, shortPath } from '../../format.js';
import type { Criticality } from '../../../shared/ipc.js';

/**
 * Small presentational helpers shared by the control-plane screens. They read the shared types only:
 * nothing here invents a field, and a status is always spelled out as text, never carried by colour.
 */

export type ChipTone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';

/** What each persisted state means to an operator. `unresolved` is spelled out: it is the one most easily misread. */
export const RUN_STATUS_HELP: Record<RunStatus, string> = {
  pending: 'Recorded and queued; no worker has started it',
  running: 'A worker is executing it',
  succeeded: 'Every stage succeeded',
  failed: 'A stage failed or was denied',
  unresolved: 'Outcome unknown — an effect may or may not have applied; a human must check',
};

export function runStatusTone(status: RunStatus): ChipTone {
  switch (status) {
    case 'succeeded':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'unresolved':
      return 'warn';
    case 'running':
      return 'info';
    case 'pending':
      return 'neutral';
  }
}

function runStatusIcon(status: RunStatus): 'check' | 'alert' | 'activity' | 'info' {
  switch (status) {
    case 'succeeded':
      return 'check';
    case 'failed':
    case 'unresolved':
      return 'alert';
    case 'running':
      return 'activity';
    case 'pending':
      return 'info';
  }
}

export function RunStatusChip({ status }: { status: RunStatus }): ReactElement {
  return (
    <span title={RUN_STATUS_HELP[status]}>
      <Chip tone={runStatusTone(status)} icon={runStatusIcon(status)}>
        {status}
      </Chip>
    </span>
  );
}

/** The level as a chip, with the plain-language meaning of the level as its title. */
export const CRITICALITY_TEXT: Record<Criticality['level'], string> = {
  critical: 'Critical: at least one critical reason applies; the exact reasons are listed below.',
  elevated: 'Elevated: at least one elevated reason applies; the exact reasons are listed below.',
  routine: 'Routine: no critical or elevated reason applies to the recorded artifacts and approvals.',
};

export function criticalityTone(level: Criticality['level']): ChipTone {
  switch (level) {
    case 'critical':
      return 'danger';
    case 'elevated':
      return 'warn';
    case 'routine':
      return 'ok';
  }
}

export function CriticalityChip({ criticality }: { criticality: Criticality }): ReactElement {
  return (
    <span title={CRITICALITY_TEXT[criticality.level]}>
      <Chip
        tone={criticalityTone(criticality.level)}
        icon={criticality.level === 'routine' ? 'check' : 'alert'}
      >
        {criticality.level}
      </Chip>
    </span>
  );
}

/** A timestamp that may arrive as an ISO string (runs, events) or epoch milliseconds (approvals). */
export function fmtTimestamp(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  if (typeof value === 'number') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : fmtDate(date.toISOString());
  }
  return fmtDate(value);
}

/** An error's message, whatever an IPC rejection actually carried. */
export function errorMessage(error: unknown): string {
  return operatorMessage(error);
}

/** A path with its short form visible, the full path in the title, and a copy button. */
export function PathText({ path, max = 72, label }: { path: string; max?: number; label?: string }): ReactElement {
  return (
    <span className="row">
      <span className="mono small" title={path}>
        {shortPath(path, max)}
      </span>
      <Button
        size="sm"
        variant="ghost"
        icon="copy"
        aria-label={label ?? `Copy path ${path}`}
        onClick={() => {
          void navigator.clipboard.writeText(path).catch(() => undefined);
        }}
      >
        Copy
      </Button>
    </span>
  );
}

/** What a run spent on models, per stage, from its `model.usage` events. */
export function UsageTable({ usage }: { usage: RunUsage }): ReactElement {
  return (
    <div className="table-wrap" tabIndex={0}>
      <table>
        <caption className="visually-hidden">Model usage by stage</caption>
        <thead>
          <tr>
            <th scope="col">Stage</th>
            <th scope="col" className="num">
              Calls
            </th>
            <th scope="col" className="num">
              Tokens in
            </th>
            <th scope="col" className="num">
              Cached in
            </th>
            <th scope="col" className="num">
              Tokens out
            </th>
            <th scope="col" className="num">
              Cost
            </th>
          </tr>
        </thead>
        <tbody>
          {usage.byStage.map((stage) => (
            <tr key={stage.stage}>
              <td>{stage.stage}</td>
              <td className="num">{fmtNumber(stage.calls)}</td>
              <td className="num">{fmtNumber(stage.tokensIn)}</td>
              <td className="num">{fmtNumber(stage.cachedTokensIn)}</td>
              <td className="num">{fmtNumber(stage.tokensOut)}</td>
              <td className="num">{fmtUsd(stage.costUsd)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>
              <strong>Total</strong>
            </td>
            <td className="num">{fmtNumber(usage.calls)}</td>
            <td className="num">{fmtNumber(usage.tokensIn)}</td>
            <td className="num">{fmtNumber(usage.cachedTokensIn)}</td>
            <td className="num">{fmtNumber(usage.tokensOut)}</td>
            <td className="num">{fmtUsd(usage.costUsd)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
