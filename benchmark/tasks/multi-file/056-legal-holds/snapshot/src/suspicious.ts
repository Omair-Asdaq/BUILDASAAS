import type { AuditRecord } from './events.js';

export interface Burst {
  readonly tenant: string;
  readonly subject: string;
  readonly count: number;
  readonly from: number;
  readonly to: number;
}

/**
 * Runs of at least `threshold` failed logins (`user.login_failed`) for one subject of one tenant, each within
 * `windowMs` of the run's first; the earliest run first.
 */
export function failedLoginBursts(records: readonly AuditRecord[], windowMs: number, threshold: number): Burst[] {
  const bySubject = new Map<string, AuditRecord[]>();
  for (const record of records) {
    if (record.action !== 'user.login_failed') {
      continue;
    }
    const id = `${record.tenant} ${record.subject}`;
    bySubject.set(id, [...(bySubject.get(id) ?? []), record]);
  }
  const bursts: Burst[] = [];
  for (const failures of bySubject.values()) {
    let start = 0;
    while (start < failures.length) {
      let end = start;
      while (end + 1 < failures.length && failures[end + 1].at - failures[start].at <= windowMs) {
        end += 1;
      }
      const count = end - start + 1;
      if (count >= threshold) {
        const first = failures[start];
        bursts.push({ tenant: first.tenant, subject: first.subject, count, from: first.at, to: failures[end].at });
        start = end + 1;
      } else {
        start += 1;
      }
    }
  }
  return bursts.sort((a, b) => a.from - b.from || (a.subject < b.subject ? -1 : 1));
}
