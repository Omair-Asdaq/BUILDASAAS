// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { backoffSchedule } from '../snapshot/src/backoff.js';

describe('back-off schedule', () => {
  it('doubles the ceiling from the base and caps it at the maximum', () => {
    expect(backoffSchedule({ attempts: 5, baseMs: 100, maxMs: 1000, random: () => 0.999999 })).toEqual([
      100, 200, 400, 800, 1000,
    ]);
  });

  it('jitters each delay from zero to the ceiling', () => {
    expect(backoffSchedule({ attempts: 5, baseMs: 100, maxMs: 1000, random: () => 0.5 })).toEqual([
      50, 100, 200, 400, 500,
    ]);
    expect(backoffSchedule({ attempts: 3, baseMs: 10, maxMs: 10, random: () => 0 })).toEqual([0, 0, 0]);
  });

  it('calls random exactly once per attempt, in order', () => {
    const draws = [0.1, 0.9, 0.5];
    let calls = 0;
    const schedule = backoffSchedule({
      attempts: 3,
      baseMs: 100,
      maxMs: 10_000,
      random: () => draws[calls++] ?? 0,
    });
    expect(calls).toBe(3);
    expect(schedule).toEqual([10, 180, 200]);
  });

  it('refuses a schedule that cannot exist, naming the field', () => {
    const random = (): number => 0;
    expect(() => backoffSchedule({ attempts: 0, baseMs: 1, maxMs: 1, random })).toThrow(/attempts/);
    expect(() => backoffSchedule({ attempts: 1, baseMs: 0, maxMs: 1, random })).toThrow(/baseMs/);
    expect(() => backoffSchedule({ attempts: 1, baseMs: 10, maxMs: 5, random })).toThrow(/maxMs/);
    expect(() => backoffSchedule({ attempts: 1.5, baseMs: 1, maxMs: 1, random })).toThrow(RangeError);
  });
});
