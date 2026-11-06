import { describe, expect, it, vi } from 'vitest';

import { CANCEL_POLL_INTERVAL_MS, CancellationMonitoringError, CancellationRequestedError, RunCancellationSource } from './index.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(predicate: () => boolean, deadlineMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > deadlineMs) {
      throw new Error(`timed out after ${String(deadlineMs)} ms waiting for the condition`);
    }
    await sleep(5);
  }
}

/** A run store whose read answers one entry per poll, then `false` forever. */
function answering(answers: readonly (boolean | Error)[]): {
  reads: () => number;
  store: { cancelRequested: () => Promise<boolean> };
} {
  let reads = 0;
  return {
    reads: () => reads,
    store: {
      cancelRequested: (): Promise<boolean> => {
        const answer = answers[reads] ?? false;
        reads += 1;
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
  };
}

describe('the run cancellation source', () => {
  it('stops work when cancellation monitoring remains stalled', async () => {
    vi.useFakeTimers();
    const source = new RunCancellationSource({ cancelRequested: () => new Promise<boolean>(() => {}) }, 'stalled');
    try {
      source.start();
      await vi.advanceTimersByTimeAsync(5_500);
      expect(source.signal.aborted).toBe(true);
      expect(source.signal.reason).toBeInstanceOf(CancellationMonitoringError);
    } finally {
      source.stop();
      vi.useRealTimers();
    }
  });

  it('stops after sustained failed reads without inventing a cancellation request', async () => {
    vi.useFakeTimers();
    const errors: unknown[] = [];
    const source = new RunCancellationSource({ cancelRequested: () => Promise.reject(new Error('offline')) }, 'offline', {
      onPollError: (error) => errors.push(error),
    });
    try {
      source.start();
      await vi.advanceTimersByTimeAsync(5_500);
      expect(source.signal.reason).toBeInstanceOf(CancellationMonitoringError);
      expect(errors.length).toBeGreaterThan(1);
    } finally {
      source.stop();
      vi.useRealTimers();
    }
  });

  it('ignores a late poll after monitoring has stopped', async () => {
    let resolveRead: ((value: boolean) => void) | undefined;
    const source = new RunCancellationSource({ cancelRequested: () => new Promise<boolean>((resolve) => {
      resolveRead = resolve;
    }) }, 'stopped', { intervalMs: 5 });
    source.start();
    await waitUntil(() => resolveRead !== undefined);
    source.stop();
    resolveRead?.(true);
    await sleep(10);
    expect(source.signal.aborted).toBe(false);
  });

  it('aborts its controller when the record says the run was cancelled, and stops polling', async () => {
    const { store, reads } = answering([false, false, true]);
    const source = new RunCancellationSource(store, 'run-1', { intervalMs: 5 });

    source.start();
    await waitUntil(() => source.signal.aborted);

    expect(source.signal.reason).toBeInstanceOf(CancellationRequestedError);
    expect((source.signal.reason as Error).name).toBe('AbortError');
    expect((source.signal.reason as Error).message).toContain("run 'run-1'");
    expect(reads()).toBe(3);

    // A true intent ends the poll: nothing more is read.
    const after = reads();
    await sleep(40);
    expect(reads()).toBe(after);
    expect(source.pollCount()).toBe(3);
  });

  it('never treats a failed read as a cancellation, and reports it', async () => {
    const { store } = answering([new Error('the database is unreachable')]);
    const errors: unknown[] = [];
    const source = new RunCancellationSource(store, 'run-2', {
      intervalMs: 5,
      onPollError: (error) => errors.push(error),
    });

    source.start();
    await waitUntil(() => errors.length > 0);
    await sleep(20);
    source.stop();

    expect(source.signal.aborted).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
    expect((errors[0] as Error).message).toContain('unreachable');
  });

  it('does not poll when no body is running: nothing before start, nothing after stop', async () => {
    const { store, reads } = answering([false, false, false, false]);
    const source = new RunCancellationSource(store, 'run-3', { intervalMs: 5 });

    await sleep(30);
    expect(reads()).toBe(0);

    source.start();
    source.stop();
    await sleep(40);
    expect(reads()).toBe(0);
    expect(source.pollCount()).toBe(0);
  });

  it('keeps one timer when start is called twice, so one stop ends the polling', async () => {
    const { store, reads } = answering([]);
    const source = new RunCancellationSource(store, 'run-4', { intervalMs: 5 });

    source.start();
    source.start();
    await waitUntil(() => reads() > 0);
    source.stop();

    const stopped = reads();
    // A second, uncleared interval would keep reading after the single stop.
    await sleep(40);
    expect(reads()).toBe(stopped);
    expect(source.signal.aborted).toBe(false);
  });

  it('does not restart an already-aborted source', async () => {
    const { store, reads } = answering([true]);
    const source = new RunCancellationSource(store, 'run-5', { intervalMs: 5 });

    source.start();
    await waitUntil(() => source.signal.aborted);
    const abortedAt = reads();

    source.start();
    await sleep(30);
    expect(reads()).toBe(abortedAt);
  });

  it('uses the configured nominal poll interval', () => {
    // The interval does not bound database latency, event-loop delay or transport unwinding.
    expect(CANCEL_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(100);
    expect(CANCEL_POLL_INTERVAL_MS).toBeLessThanOrEqual(500);
  });
});
