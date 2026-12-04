import { describe, expect, it } from 'vitest';
import {
  GENESIS_HASH,
  MAX_PII_SCAN_CHARS,
  canPromoteToProcedural,
  computeEventHash,
  containsPii,
  redactPii,
  stableStringify,
  verifyChain,
} from './index.js';
import type { ChainedEvent } from './index.js';

interface Entry {
  actor: string;
  type: string;
  payload: unknown;
  at: string;
}

function chainOf(entries: Entry[]): ChainedEvent[] {
  let prev = GENESIS_HASH;
  return entries.map((entry, index) => {
    const hash = computeEventHash(prev, entry);
    const event: ChainedEvent = { seq: index + 1, ...entry, prevHash: prev, hash };
    prev = hash;
    return event;
  });
}

describe('event chain', () => {
  it('stable-stringifies with sorted keys', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it('verifies an untampered chain', () => {
    const chain = chainOf([
      { actor: 'system', type: 'run.started', payload: { runId: 'r1' }, at: '2026-01-01T00:00:00.000Z' },
      { actor: 'system', type: 'run.finished', payload: { runId: 'r1' }, at: '2026-01-01T00:01:00.000Z' },
    ]);
    expect(verifyChain(chain)).toEqual({ valid: true, brokenAtSeq: null });
  });

  it('detects a tampered payload', () => {
    const chain = chainOf([
      { actor: 'system', type: 'run.started', payload: { runId: 'r1' }, at: '2026-01-01T00:00:00.000Z' },
      { actor: 'system', type: 'run.finished', payload: { runId: 'r1' }, at: '2026-01-01T00:01:00.000Z' },
    ]);
    const tampered = chain.map((event, index) =>
      index === 0 ? { ...event, payload: { runId: 'evil' } } : event,
    );
    expect(verifyChain(tampered)).toEqual({ valid: false, brokenAtSeq: 1 });
  });

  it('detects a broken link', () => {
    const [first] = chainOf([
      { actor: 'system', type: 'run.started', payload: null, at: '2026-01-01T00:00:00.000Z' },
    ]);
    if (first === undefined) {
      throw new Error('expected one event');
    }
    expect(verifyChain([{ ...first, prevHash: 'deadbeef' }]).brokenAtSeq).toBe(1);
  });
});

describe('pii', () => {
  it('detects and redacts emails', () => {
    expect(containsPii('contact me at jane@example.com')).toBe(true);
    expect(redactPii('contact me at jane@example.com')).toBe('contact me at [redacted-email]');
  });

  it('leaves clean text alone', () => {
    expect(containsPii('no personal data here')).toBe(false);
  });

  it('detects a phone number with or without separators', () => {
    expect(containsPii('call +1 (555) 123-4567')).toBe(true);
    expect(containsPii('call 5551234567')).toBe(true);
    expect(containsPii('call 555.123.4567')).toBe(true);
    expect(redactPii('call 5551234567')).toBe('call [redacted-phone]');
  });

  it('does not read a UUID as a phone number', () => {
    // A UUID segment is four hex digits, so a run of two segments can hold eight digits and separators
    // but never ten: the tail `88-4017-9` of this id used to be tagged as a phone number, which made
    // the postgres round-trip test fail for some ids and not others.
    const uuids = [
      '85a93247-cd88-4017-9de5-c7605c19fff7',
      '3f2b8c1e-9a4d-4f6b-8c2e-1d5a7b9c0e3f',
      'invoice export is a top request (81643bd0-5a59-4ab5-ad2d-610f9dd96ce0)',
    ];
    for (const uuid of uuids) {
      expect(containsPii(uuid), uuid).toBe(false);
    }
  });

  it('does not read an all-digit UUID tail as a phone number', () => {
    // A UUID's last segment is twelve hex digits, so when none of them is a letter it is twelve
    // adjacent digits - which is a valid phone run. Two formats hit it: the bare tail, and a
    // four-digit segment followed by the all-digit tail, which reaches ten digits with separators.
    // Measured at a 1.16% false-positive rate over 200,000 randomUUID() values before this case.
    const ids = [
      'ac516718-5d05-434f-a988-973554480524',
      '1ce91ec3-5591-4369-9607-819488419935',
      'trailer 54c092dc-2146-4227-9628-85bfa37bb094',
      'trailer 64251276-1297-4aae-9fee-47420490f991',
    ];
    for (const id of ids) {
      expect(containsPii(id), id).toBe(false);
      // Redaction must leave it byte-for-byte intact: this value is an identifier, not personal data.
      expect(redactPii(id), id).toBe(id);
    }
  });
});

describe('procedural promotion', () => {
  it('requires trusted, attributed content', () => {
    expect(canPromoteToProcedural({ trustLabel: 'untrusted', provenanceRef: 'p1' })).toBe(false);
    expect(canPromoteToProcedural({ trustLabel: 'trusted', provenanceRef: null })).toBe(false);
    expect(canPromoteToProcedural({ trustLabel: 'trusted', provenanceRef: 'p2' })).toBe(true);
  });
});

describe('untrusted-input safety', () => {
  it('drops dangerous keys from event payloads (no prototype pollution)', () => {
    const hostile = JSON.parse('{"a":1,"__proto__":{"polluted":true},"constructor":{"x":1}}') as Record<
      string,
      unknown
    >;
    expect(stableStringify(hostile)).toBe('{"a":1}');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('bounds the text scanned for PII', () => {
    const huge = `${'a'.repeat(MAX_PII_SCAN_CHARS * 3)}jane@example.com`;
    expect(containsPii(huge)).toBe(false);
  });
});
