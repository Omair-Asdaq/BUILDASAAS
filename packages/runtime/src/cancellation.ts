import type { RunStore } from './run-store.js';

/**
 * How often the executor asks the run record whether a cancellation was requested **while a stage body
 * runs**. One indexed single-row read every 250 ms, only for the duration of a body.
 *
 * The cost, named rather than implied: a minute-long model call makes about 240 such reads (a
 * primary-key lookup on `run`), and a stage
 * body that runs for hours keeps paying it. It buys the one thing a boundary-only check cannot: an
 * operator's stop reaches the provider call or the sandbox command that is already in flight.
 */
export const CANCEL_POLL_INTERVAL_MS = 250;
/** Maximum time a running stage may go without a successful cancellation-state read. */
export const CANCEL_MONITOR_TIMEOUT_MS = 5_000;

/**
 * The error an in-flight abort raises. `name` is the standard `AbortError`, so a transport, a fetch or
 * a provider adapter that classifies aborts already recognises it; the message names the run, so a
 * stage detail or a log line says what the abort was about.
 */
export class CancellationRequestedError extends Error {
  constructor(runId: string) {
    super(`cancellation was requested for run '${runId}' while a stage body was running`);
    this.name = 'AbortError';
  }
}

/** Monitoring failed; this is not evidence that an operator requested cancellation. */
export class CancellationMonitoringError extends Error {
  constructor(runId: string) {
    super(`cancellation monitoring for run '${runId}' became unavailable while a stage was running`);
    this.name = 'AbortError';
  }
}

export interface CancellationSourceOptions {
  /** The poll interval. Production uses {@link CANCEL_POLL_INTERVAL_MS}; tests shorten it. */
  intervalMs?: number;
  /** Where a failed poll is reported. A failed poll is not itself an operator cancellation. */
  onPollError?: (error: unknown) => void;
}

/**
 * A run's cancellation source: one `AbortController` plus a bounded poll of the run record.
 *
 * It polls only while a body is running — `start` immediately before, `stop` as soon as the body
 * settles, succeeds or throws — because the read *between* stages is the executor's boundary check and
 * needs no timer. Three rules it keeps:
 *
 * - a **true** intent aborts the controller, which is what reaches the model or sandbox call;
 * - a **failed** read is not an intent: transient failures are reported, but sustained unavailability
 *   aborts with a distinct monitoring error because continuing indefinitely cannot honor a stop;
 * - nothing polls after `stop`, so a settled stage leaves no timer behind to hold the process open.
 */
export class RunCancellationSource {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setInterval> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private polling = false;
  private polls = 0;

  constructor(
    private readonly runs: Pick<RunStore, 'cancelRequested'>,
    private readonly runId: string,
    private readonly options: CancellationSourceOptions = {},
  ) {}

  /** The signal a stage body hands to its model and sandbox calls. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** How many reads the poll has made, so a test can show it stops rather than merely that it idled. */
  pollCount(): number {
    return this.polls;
  }

  start(): void {
    if (this.timer !== undefined || this.controller.signal.aborted) {
      return;
    }
    const intervalMs = this.options.intervalMs ?? CANCEL_POLL_INTERVAL_MS;
    this.generation += 1;
    this.armWatchdog();
    this.timer = setInterval(() => {
      void this.poll();
    }, intervalMs);
    // A timer that outlived its run must not be the reason a process stays alive.
    this.timer.unref?.();
  }

  stop(): void {
    this.generation += 1;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.watchdog !== undefined) {
      clearTimeout(this.watchdog);
      this.watchdog = undefined;
    }
  }

  private armWatchdog(): void {
    if (this.watchdog !== undefined) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      this.stop();
      this.controller.abort(new CancellationMonitoringError(this.runId));
    }, CANCEL_MONITOR_TIMEOUT_MS);
    this.watchdog.unref?.();
  }

  private async poll(): Promise<void> {
    // One read at a time: a store slower than the interval must not queue reads behind each other.
    if (this.polling || this.controller.signal.aborted) {
      return;
    }
    this.polling = true;
    this.polls += 1;
    const generation = this.generation;
    try {
      const canceled = await this.runs.cancelRequested(this.runId);
      if (generation !== this.generation || this.timer === undefined) return;
      if (canceled) {
        this.stop();
        this.controller.abort(new CancellationRequestedError(this.runId));
      } else {
        this.armWatchdog();
      }
    } catch (error) {
      if (generation === this.generation && this.timer !== undefined) {
        try {
          this.options.onPollError?.(error);
        } catch {
          // Reporting must not disable the watchdog or produce an unhandled rejection.
        }
      }
    } finally {
      this.polling = false;
    }
  }
}
