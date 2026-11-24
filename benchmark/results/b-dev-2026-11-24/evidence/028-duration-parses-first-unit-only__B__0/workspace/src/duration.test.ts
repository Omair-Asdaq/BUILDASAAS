import { describe, expect, it } from 'vitest';

import { loadConfig } from './config.js';
import { formatDuration, parseDuration } from './duration.js';

describe('durations', () => {
  it('parses a single unit', () => {
    expect(parseDuration('30s')).toBe(30_000);
    expect(parseDuration('250ms')).toBe(250);
    expect(parseDuration('2d')).toBe(172_800_000);
  });

  it('formats the largest units first', () => {
    expect(formatDuration(5_400_000)).toBe('1h30m');
    expect(formatDuration(0)).toBe('0ms');
  });

  it('refuses text that is not a duration', () => {
    expect(() => parseDuration('soon')).toThrow(RangeError);
  });

  it('reads the defaults', () => {
    expect(loadConfig({})).toEqual({ requestTimeoutMs: 30_000, idleTimeoutMs: 300_000 });
  });
});
