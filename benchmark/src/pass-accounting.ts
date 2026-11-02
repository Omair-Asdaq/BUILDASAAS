import type { CapstoneAttemptHooks } from './capstone.js';
import type { RunInput } from './executors.js';
import {
  assertKnownPassUsage,
  beginPassAttempt,
  finalizePassAttempt,
  readPassLedger,
  type PassAttemptUsage,
} from './pass-budget.js';
import type { RunAttemptOutcome } from './runner.js';
import type { TaskRunRecord } from './types.js';

/**
 * The pass-ledger protocol every live entry point speaks, in one place.
 *
 * `begin` records a durable intent **before** the call that can spend; `complete` closes it with the
 * usage the call reported, and `abandon` closes it as unknown when the call threw or reported nothing.
 * There is deliberately no way to close an attempt as a known zero without saying so: a missing usage
 * report and a free call are different facts, and only the second may be recorded as `$0`.
 */
export interface PassRecorder {
  begin(route: string): string;
  /** Close with measured usage; throws when that usage is incomplete, which stops the pass. */
  complete(id: string, usage: PassAttemptUsage): void;
  /** Close with no measured usage. Recorded as unknown, never as zero. */
  abandon(id: string, runs?: number): void;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createPassRecorder(path: string): PassRecorder {
  return {
    begin: (route) => beginPassAttempt(path, { route }).id,
    complete: (id, usage) => {
      finalizePassAttempt(path, id, usage);
      // Stop the pass here when what it recorded is incomplete: a known unknown-usage marker refuses,
      // and so does the open attempt that a concurrent live path would have left.
      assertKnownPassUsage(readPassLedger(path));
    },
    abandon: (id, runs = 1) => {
      // The call threw before it produced a record, so its spend is unknown, not zero. A ledger failure
      // is reported beside the caller's own error instead of replacing it — and the intent then stays
      // on the ledger, which refuses the next live pass rather than looking complete.
      try {
        finalizePassAttempt(path, id, { costUsd: 0, unknownUsage: true, runs });
      } catch (error) {
        console.error(`live pass ledger: attempt ${id} could not be closed after a failed call: ${message(error)}`);
      }
    },
  };
}

/**
 * Run one live call under a recorded intent. A call that throws is closed as unknown and rethrown
 * unchanged; a call that returns is closed with the usage `usageOf` reads from its own result.
 */
export async function withRecordedAttempt<Result>(
  recorder: PassRecorder,
  route: string,
  call: () => Promise<Result>,
  usageOf: (result: Result) => PassAttemptUsage,
  runs = 1,
): Promise<Result> {
  const id = recorder.begin(route);
  let result: Result;
  try {
    result = await call();
  } catch (error) {
    recorder.abandon(id, runs);
    throw error;
  }
  recorder.complete(id, usageOf(result));
  return result;
}

/** The route an intent records for one executed run, as a reader of the ledger would need it. */
export function runAttemptRoute(input: RunInput): string {
  return `run ${input.configuration.id} ${input.task.manifest.id} repeat ${String(input.repeat)}`;
}

/**
 * The `runSplit` hooks for one live pass: an intent per executed run, closed from the scored record or
 * as unknown when the run threw. The map is per command, so two runs cannot close each other's intent.
 */
export function runAttemptHooks(recorder: PassRecorder): {
  onAttemptStart: (input: RunInput) => void;
  onAttemptEnd: (input: RunInput, outcome: RunAttemptOutcome) => void;
} {
  const open = new Map<string, string>();
  return {
    onAttemptStart: (input) => {
      const route = runAttemptRoute(input);
      open.set(route, recorder.begin(route));
    },
    onAttemptEnd: (input, outcome) => {
      const route = runAttemptRoute(input);
      const id = open.get(route);
      open.delete(route);
      if (id === undefined) {
        throw new Error(`live pass accounting: no recorded intent for ${route}`);
      }
      if (outcome.record === null) {
        recorder.abandon(id);
        return;
      }
      recorder.complete(id, recordUsage(outcome.record));
    },
  };
}

/** What a completed run contributes to the pass: its measured spend, its incompleteness, one run. */
export function recordUsage(record: TaskRunRecord): PassAttemptUsage {
  return {
    costUsd: record.efficiency.costUsd,
    ...(record.efficiency.unknownUsage === undefined ? {} : { unknownUsage: record.efficiency.unknownUsage }),
  };
}

/** The `runCapstone` hooks for one live capstone: one intent per scenario. */
export function capstoneAttemptHooks(recorder: PassRecorder): CapstoneAttemptHooks {
  const open = new Map<string, string>();
  return {
    begin: (label) => {
      open.set(label, recorder.begin(label));
    },
    end: (label, usage) => {
      const id = open.get(label);
      open.delete(label);
      if (id === undefined) {
        throw new Error(`live pass accounting: no recorded intent for ${label}`);
      }
      if (usage === null) {
        recorder.abandon(id);
        return;
      }
      recorder.complete(id, {
        costUsd: usage.costUsd,
        // A scenario record that does not state completeness is incomplete: absent is not zero.
        ...(usage.unknownUsage === undefined ? {} : { unknownUsage: usage.unknownUsage }),
      });
    },
  };
}
