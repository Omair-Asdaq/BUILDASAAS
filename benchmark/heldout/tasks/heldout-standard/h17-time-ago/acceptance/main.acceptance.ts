// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { timeAgo } from '../snapshot/src/ago.js';

const NOW = new Date('2026-10-19T12:00:00.000Z');
const ago = (seconds: number): string => timeAgo(new Date(NOW.getTime() - seconds * 1000), NOW);

describe('timeAgo', () => {
  it('says just now, then one minute, then rounded minutes', () => {
    expect(ago(0)).toBe('just now');
    expect(ago(44.9)).toBe('just now');
    expect(ago(45)).toBe('1 minute ago');
    expect(ago(89)).toBe('1 minute ago');
    expect(ago(90)).toBe('2 minutes ago');
    expect(ago(149)).toBe('2 minutes ago');
    expect(ago(150)).toBe('3 minutes ago');
    expect(ago(44 * 60 + 59)).toBe('45 minutes ago');
  });

  it('moves to hours, then days, at the stated thresholds', () => {
    expect(ago(45 * 60)).toBe('1 hour ago');
    expect(ago(89 * 60)).toBe('1 hour ago');
    expect(ago(90 * 60)).toBe('2 hours ago');
    expect(ago(21 * 3600 + 59 * 60)).toBe('22 hours ago');
    expect(ago(22 * 3600)).toBe('1 day ago');
    expect(ago(35 * 3600 + 59 * 60)).toBe('1 day ago');
    expect(ago(36 * 3600)).toBe('2 days ago');
    expect(ago(24 * 86400 + 23 * 3600)).toBe('25 days ago');
  });

  it('gives the date from 25 days on, and refuses the future', () => {
    expect(ago(25 * 86400)).toBe('2026-09-24');
    expect(timeAgo(new Date('2020-02-29T23:59:59.000Z'), NOW)).toBe('2020-02-29');
    expect(timeAgo(new Date(NOW.getTime() + 1), NOW)).toBe('in the future');
  });
});
