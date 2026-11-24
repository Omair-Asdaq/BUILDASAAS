// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../snapshot/src/config.js';
import { formatDuration, parseDuration } from '../snapshot/src/duration.js';

describe('durations with several units', () => {
  it('sums every group', () => {
    expect(parseDuration('1h30m')).toBe(5_400_000);
    expect(parseDuration('1d 2h')).toBe(93_600_000);
    expect(parseDuration('1m30s500ms')).toBe(90_500);
    expect(parseDuration('  45s ')).toBe(45_000);
    expect(parseDuration('0s')).toBe(0);
  });

  it('refuses anything else, naming the text', () => {
    for (const text of ['', '   ', '10mins', '5x', '-5s', '1.5h', '30m1h', '1h1h', '1h30', '1 h', 'h']) {
      expect(() => parseDuration(text), text).toThrow(RangeError);
    }
    expect(() => parseDuration('10mins')).toThrow(/10mins/);
  });

  it('round-trips through formatDuration', () => {
    for (const ms of [1, 999, 60_000, 5_400_000, 90_061_001]) {
      expect(parseDuration(formatDuration(ms))).toBe(ms);
    }
  });

  it('reads a multi-unit timeout from the config', () => {
    expect(loadConfig({ REQUEST_TIMEOUT: '1h30m' })).toEqual({
      requestTimeoutMs: 5_400_000,
      idleTimeoutMs: 300_000,
    });
    expect(() => loadConfig({ IDLE_TIMEOUT: '10mins' })).toThrow(RangeError);
  });
});
