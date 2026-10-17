import type { Job, JobStore } from './jobs.js';

/** What became of a job whose lease ran out. */
export interface Expiry {
  readonly job: Job;
  /** True when it went back to the queue; false when that was its last attempt. */
  readonly retried: boolean;
}

export const LEASE_EXPIRED = 'lease expired';

/** Every leased job whose lease has run out by `now`: back to the queue at once, or failed on its last attempt. */
export function expireLeases(store: JobStore, now: number): Expiry[] {
  const expired: Expiry[] = [];
  for (const job of store.all()) {
    if (job.status !== 'leased' || job.lease === null || job.lease.expiresAt > now) {
      continue;
    }
    const retried = job.attempts < job.maxAttempts;
    const next = store.put({
      ...job,
      status: retried ? 'queued' : 'failed',
      lease: null,
      lastError: LEASE_EXPIRED,
      availableAt: retried ? now : job.availableAt,
      finishedAt: retried ? null : now,
    });
    expired.push({ job: next, retried });
  }
  return expired;
}
