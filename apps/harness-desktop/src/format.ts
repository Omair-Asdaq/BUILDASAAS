export function fmtNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

export function fmtUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return `$${value.toFixed(value !== 0 && Math.abs(value) < 0.01 ? 4 : 2)}`;
}

export function fmtPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return `${(value * 100).toFixed(1)}%`;
}

export function fmtMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}

export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${String(seconds)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes)}m ${String(seconds % 60)}s`;
}

export function fmtDate(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function shortPath(path: string, max = 52): string {
  if (path.length <= max) {
    return path;
  }
  const keep = Math.max(8, Math.floor((max - 1) / 2));
  return `${path.slice(0, keep)}…${path.slice(-keep)}`;
}

export function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
  return `${String(count)} ${count === 1 ? singular : pluralWord}`;
}

const IPC_WRAPPER = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/;

/**
 * Electron prefixes a rejected IPC call with "Error invoking remote method '…': Error:". The operator
 * needs the message main sent, not the transport wrapper.
 */
export function operatorMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error === null || error === undefined
          ? ''
          : safeString(error);
  const stripped = raw.replace(IPC_WRAPPER, '').trim();
  return stripped === '' ? 'Something went wrong.' : stripped;
}

function safeString(value: object): string {
  try {
    return JSON.stringify(value);
  } catch {
    return 'Something went wrong.';
  }
}
