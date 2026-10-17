import type { Clock } from '../clock.js';
import { WorkflowError } from '../errors.js';
import type { JsonValue } from '../json.js';
import type { Engine } from '../runtime/engine.js';
import { nextFire, parseCron } from './cron.js';
import type { CronSchedule } from './cron.js';

export interface ScheduledStart {
  readonly name: string;
  readonly workflow: string;
  readonly cron: CronSchedule;
  readonly input: JsonValue;
  nextAt: number;
  started: string[];
}

/**
 * Workflows started on a cron schedule. `tick()` starts every schedule that is due, once per fire time, with
 * an idempotency key of schedule name and fire time, so a tick repeated after a crash starts nothing twice.
 */
export class Scheduler {
  private readonly schedules = new Map<string, ScheduledStart>();

  constructor(
    private readonly engine: Engine,
    private readonly clock: Clock,
  ) {}

  add(name: string, workflow: string, cron: string, input: JsonValue = null): ScheduledStart {
    if (this.schedules.has(name)) {
      throw new WorkflowError('duplicate_definition', `schedule ${name} already exists`);
    }
    const parsed = parseCron(cron);
    const schedule: ScheduledStart = { name, workflow, cron: parsed, input, nextAt: nextFire(parsed, this.clock.now()), started: [] };
    this.schedules.set(name, schedule);
    return schedule;
  }

  remove(name: string): boolean {
    return this.schedules.delete(name);
  }

  /** Starts every due schedule (each fire time missed since the last tick, in order); returns the instance ids. */
  tick(): string[] {
    const now = this.clock.now();
    const started: string[] = [];
    for (const schedule of [...this.schedules.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      while (schedule.nextAt <= now) {
        const instance = this.engine.start(schedule.workflow, schedule.input, {
          idempotencyKey: `schedule:${schedule.name}:${schedule.nextAt}`,
        });
        schedule.started.push(instance.id);
        started.push(instance.id);
        schedule.nextAt = nextFire(schedule.cron, schedule.nextAt);
      }
    }
    return started;
  }

  list(): ScheduledStart[] {
    return [...this.schedules.values()];
  }
}
