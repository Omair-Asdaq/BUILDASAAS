// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { debounce } from '../snapshot/src/debounce.js';
import type { Clock } from '../snapshot/src/debounce.js';

/** A clock that only moves when told to, firing due timers in time order (then in the order set). */
class FakeClock implements Clock {
  private time = 0;
  private nextId = 1;
  private timers = new Map<number, { due: number; fn: () => void }>();

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { due: this.time + ms, fn });
    return id;
  }

  clearTimeout(id: number): void {
    this.timers.delete(id);
  }

  advanceTo(target: number): void {
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.due <= target)
        .sort(([a, x], [b, y]) => x.due - y.due || a - b)[0];
      if (due === undefined) {
        break;
      }
      this.timers.delete(due[0]);
      this.time = due[1].due;
      due[1].fn();
    }
    this.time = target;
  }

  scheduled(): number {
    return this.timers.size;
  }
}

describe('debounce', () => {
  it('runs once, after the last call of a burst, with its arguments', () => {
    const clock = new FakeClock();
    const runs: [number, string][] = [];
    const debounced = debounce((label: string) => runs.push([clock.now(), label]), 100, { clock });
    for (const [at, label] of [
      [0, 'a'],
      [50, 'b'],
      [100, 'c'],
    ] as const) {
      clock.advanceTo(at);
      debounced.call(label);
    }
    expect(debounced.pending()).toBe(true);
    clock.advanceTo(1_000);
    expect(runs).toEqual([[200, 'c']]);
    expect(debounced.pending()).toBe(false);
  });

  it('never waits longer than maxWait after a burst began, and starts a new burst after a run', () => {
    const clock = new FakeClock();
    const runs: [number, number][] = [];
    const debounced = debounce((at: number) => runs.push([clock.now(), at]), 100, {
      clock,
      maxWaitMs: 250,
    });
    for (let at = 0; at <= 600; at += 60) {
      clock.advanceTo(at);
      debounced.call(at);
    }
    clock.advanceTo(1_000);
    expect(runs).toEqual([
      [250, 240],
      [550, 540],
      [700, 600],
    ]);
  });

  it('flushes now with the latest arguments, and leaves nothing scheduled', () => {
    const clock = new FakeClock();
    const runs: number[] = [];
    const debounced = debounce((value: number) => runs.push(value), 100, { clock });
    debounced.call(1);
    debounced.call(2);
    debounced.flush();
    expect(runs).toEqual([2]);
    expect(debounced.pending()).toBe(false);
    clock.advanceTo(1_000);
    expect(runs).toEqual([2]);
    debounced.flush();
    expect(runs).toEqual([2]);
  });

  it('cancels a pending run', () => {
    const clock = new FakeClock();
    const runs: number[] = [];
    const debounced = debounce((value: number) => runs.push(value), 100, { clock });
    debounced.call(1);
    debounced.cancel();
    expect(debounced.pending()).toBe(false);
    clock.advanceTo(1_000);
    expect(runs).toEqual([]);
    debounced.call(3);
    clock.advanceTo(2_000);
    expect(runs).toEqual([3]);
  });

  it('uses only the injected clock', () => {
    const clock = new FakeClock();
    const debounced = debounce(() => undefined, 100, { clock });
    debounced.call();
    expect(clock.scheduled()).toBe(1);
    debounced.call();
    expect(clock.scheduled()).toBe(1);
  });

  it('refuses a wait it cannot honour', () => {
    const clock = new FakeClock();
    expect(() => debounce(() => undefined, -1, { clock })).toThrow(RangeError);
    expect(() => debounce(() => undefined, Number.NaN, { clock })).toThrow(RangeError);
    expect(() => debounce(() => undefined, 100, { clock, maxWaitMs: 50 })).toThrow(RangeError);
    expect(() =>
      debounce(() => undefined, 100, { clock, maxWaitMs: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
  });
});
