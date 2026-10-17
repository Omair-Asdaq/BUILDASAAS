import type { HistoryEvent } from '../runtime/history.js';

/** A history as newline-delimited JSON, one event per line, keys in a fixed order. */
export function toNdjson(events: readonly HistoryEvent[]): string {
  return events
    .map((event) => JSON.stringify({ seq: event.seq, instanceId: event.instanceId, type: event.type, at: event.at, detail: event.detail }))
    .join('\n');
}

/** A history as CSV: `seq,at,type,step,detail`, the step pulled out of the detail when it has one. */
export function toCsv(events: readonly HistoryEvent[]): string {
  const quote = (value: string): string => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const rows = ['seq,at,type,step,detail'];
  for (const event of events) {
    const { step, ...rest } = event.detail as Record<string, unknown>;
    rows.push([String(event.seq), String(event.at), event.type, typeof step === 'string' ? step : '', quote(JSON.stringify(rest))].join(','));
  }
  return rows.join('\n');
}
