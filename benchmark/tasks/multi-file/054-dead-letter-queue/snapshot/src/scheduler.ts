import { formatDuration, type Clock } from './clock.js';
import { QueueError } from './errors.js';
import type { Job } from './jobs.js';
import { assertJobType, type EnqueueOptions, type JobQueue } from './queue.js';

export interface Schedule {
  readonly name: string;
  readonly type: string;
  readonly payload: unknown;
  /** How often a job is due. */
  readonly everyMs: number;
  /** The first slot; then one every `everyMs`. */
  readonly startAt: number;
  readonly options: Omit<EnqueueOptions, 'idempotencyKey' | 'delayMs'>;
}

const NAME = /^[a-z][a-z0-9-]*$/;

/**
 * Enqueues jobs on a fixed interval. Each slot's job carries the idempotency key `<name>@<slot start>`, so a
 * slot is enqueued once however often `tick` runs. When slots were missed, only the latest is enqueued: a run
 * that is already late is not worth repeating.
 */
export class Scheduler {
  private readonly queue: JobQueue;
  private readonly clock: Clock;
  private readonly schedules = new Map<string, Schedule>();
  private readonly nextSlot = new Map<string, number>();
  private readonly missed = new Map<string, number>();

  constructor(queue: JobQueue, clock: Clock) {
    this.queue = queue;
    this.clock = clock;
  }

  add(name: string, type: string, payload: unknown, everyMs: number, options: Schedule['options'] = {}): Schedule {
    if (!NAME.test(name) || this.schedules.has(name)) {
      throw new QueueError('invalid_option', `a schedule needs a new name like nightly-report, got '${name}'`);
    }
    assertJobType(type);
    if (!Number.isSafeInteger(everyMs) || everyMs < 1000) {
      throw new QueueError('invalid_option', `a schedule runs at most once a second, not every ${String(everyMs)}ms`);
    }
    const schedule: Schedule = { name, type, payload, everyMs, startAt: this.clock.now(), options };
    this.schedules.set(name, schedule);
    this.nextSlot.set(name, schedule.startAt);
    this.missed.set(name, 0);
    return schedule;
  }

  remove(name: string): void {
    if (!this.schedules.delete(name)) {
      throw new QueueError('invalid_option', `there is no schedule '${name}'`);
    }
    this.nextSlot.delete(name);
    this.missed.delete(name);
  }

  /** Enqueues the latest due slot of every schedule that has one; returns the jobs. */
  tick(): Job[] {
    const now = this.clock.now();
    const enqueued: Job[] = [];
    for (const schedule of this.schedules.values()) {
      const due = this.nextSlot.get(schedule.name) ?? schedule.startAt;
      if (due > now) {
        continue;
      }
      const latest = schedule.startAt + Math.floor((now - schedule.startAt) / schedule.everyMs) * schedule.everyMs;
      enqueued.push(
        this.queue.enqueue(schedule.type, schedule.payload, {
          ...schedule.options,
          idempotencyKey: `${schedule.name}@${String(latest)}`,
        }),
      );
      this.missed.set(schedule.name, (this.missed.get(schedule.name) ?? 0) + (latest - due) / schedule.everyMs);
      this.nextSlot.set(schedule.name, latest + schedule.everyMs);
    }
    return enqueued;
  }

  /** `nightly-report: report.build every 1h, next at 2026-03-14T14:00:00.000Z, 2 missed`, one per schedule. */
  describe(): string[] {
    return [...this.schedules.values()].map((schedule) => {
      const next = new Date(this.nextSlot.get(schedule.name) ?? schedule.startAt).toISOString();
      const missed = this.missed.get(schedule.name) ?? 0;
      return `${schedule.name}: ${schedule.type} every ${formatDuration(schedule.everyMs)}, next at ${next}, ${String(missed)} missed`;
    });
  }
}
