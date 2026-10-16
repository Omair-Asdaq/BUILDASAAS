import { describe, expect, it } from 'vitest';

import { GENESIS_HASH, computeEventHash, verifyChain } from './chain.js';
import type { ChainedEvent } from './chain.js';

function chain(length: number): ChainedEvent[] {
  const events: ChainedEvent[] = [];
  let prev = GENESIS_HASH;
  for (let seq = 1; seq <= length; seq += 1) {
    const body = { actor: 'a', type: 't', payload: { seq }, at: '2026-01-01T00:00:00.000Z' };
    const hash = computeEventHash(prev, body);
    events.push({ seq, ...body, prevHash: prev, hash });
    prev = hash;
  }
  return events;
}

describe('verifyChain with a recorded tip', () => {
  it('accepts a chain that reaches its tip', () => {
    const events = chain(3);
    const tip = events[2];
    expect(verifyChain(events, { lastSeq: 3, lastHash: tip?.hash ?? '' }).valid).toBe(true);
  });

  it('detects a deleted tail, which a max(seq) anchor could not', () => {
    const events = chain(3);
    const tip = events[2];
    const truncated = events.slice(0, 2);
    expect(verifyChain(truncated, { lastSeq: 3, lastHash: tip?.hash ?? '' }).valid).toBe(false);
  });

  it('accepts rows appended after the tip by pre-tip code during a rolling deploy', () => {
    const events = chain(4);
    const tip = events[1];
    expect(verifyChain(events, { lastSeq: 2, lastHash: tip?.hash ?? '' }).valid).toBe(true);
  });

  it('detects a tip whose hash does not match the last event', () => {
    expect(verifyChain(chain(2), { lastSeq: 2, lastHash: 'not-the-hash' }).valid).toBe(false);
  });
});
