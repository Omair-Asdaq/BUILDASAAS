import type { Job } from './jobs.js';

/** Whether a worker may take the job now. */
export function isAvailable(job: Job, now: number, types?: readonly string[]): boolean {
  return job.status === 'queued' && job.availableAt <= now && (types === undefined || types.includes(job.type));
}

/** The job to hand out next: highest priority, then available longest, then enqueued first. */
export function nextJob(jobs: readonly Job[], now: number, types?: readonly string[]): Job | undefined {
  const candidates = jobs
    .filter((job) => isAvailable(job, now, types))
    .sort((a, b) => b.priority - a.priority || a.availableAt - b.availableAt || a.seq - b.seq);
  return candidates.length === 0 ? undefined : candidates[0];
}
