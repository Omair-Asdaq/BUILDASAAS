import type { AuditRecord, Detail } from './events.js';
import { redactDetails } from './redact.js';

export const CSV_HEADER = 'id,at,tenant,actor,action,category,subject,details';

function csvField(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** `amount=1200;note=late`, keys sorted. */
function detailText(details: Readonly<Record<string, Detail>>): string {
  return Object.keys(details)
    .sort()
    .map((key) => `${key}=${String(details[key])}`)
    .join(';');
}

/** One JSON object per line, times as ISO text, personal details redacted. */
export function toJsonLines(records: readonly AuditRecord[]): string {
  return records
    .map((record) => JSON.stringify({ ...record, at: new Date(record.at).toISOString(), details: redactDetails(record.details) }))
    .join('\n');
}

/** A header, then one row per record, personal details redacted. */
export function toCsv(records: readonly AuditRecord[]): string {
  const rows = records.map((record) =>
    [
      record.id,
      new Date(record.at).toISOString(),
      record.tenant,
      record.actor,
      record.action,
      record.category,
      record.subject,
      detailText(redactDetails(record.details)),
    ]
      .map(csvField)
      .join(','),
  );
  return [CSV_HEADER, ...rows].join('\n');
}
