import { createHash } from 'node:crypto';

/** Previous hash for the first event in the chain. */
export const GENESIS_HASH = '0'.repeat(64);

export interface EventInput {
  actor: string;
  type: string;
  payload: unknown;
  /** ISO-8601 with millisecond precision; the exact string is hashed. */
  at: string;
}

export interface ChainedEvent extends EventInput {
  seq: number;
  prevHash: string;
  hash: string;
}

/** Deterministic JSON (object keys sorted) so hashing is stable across runs. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

/** Keys that must never be assigned onto an object built from untrusted payload data. */
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    // Null prototype + dangerous-key filter: an untrusted payload cannot pollute other objects.
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort((a, b) => a.localeCompare(b))) {
      if (DANGEROUS_KEYS.has(key)) {
        continue;
      }
      sorted[key] = sortValue(record[key]);
    }
    return sorted;
  }
  return value;
}

export function computeEventHash(prevHash: string, input: EventInput): string {
  const material = [
    prevHash,
    input.actor,
    input.type,
    stableStringify(input.payload ?? null),
    input.at,
  ].join('\n');
  return createHash('sha256').update(material).digest('hex');
}

export interface ChainVerification {
  valid: boolean;
  brokenAtSeq: number | null;
}

/** Recomputes the chain from genesis; any edit breaks the hash and is detected. */
export function verifyChain(events: readonly ChainedEvent[]): ChainVerification {
  let prev = GENESIS_HASH;
  for (const event of events) {
    if (event.prevHash !== prev) {
      return { valid: false, brokenAtSeq: event.seq };
    }
    const expected = computeEventHash(prev, {
      actor: event.actor,
      type: event.type,
      payload: event.payload,
      at: event.at,
    });
    if (expected !== event.hash) {
      return { valid: false, brokenAtSeq: event.seq };
    }
    prev = event.hash;
  }
  return { valid: true, brokenAtSeq: null };
}
