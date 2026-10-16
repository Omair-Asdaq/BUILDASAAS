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

/**
 * Key ordering is part of the **persisted** chain: every existing event's hash was computed with
 * `localeCompare`, so it cannot be swapped for code-unit order without making the whole audit trail
 * unverifiable. Removing the locale-dependence would need a versioned hash scheme and a migration of
 * the stored hashes — not a comparator swap.
 */
function compareKeys(a: string, b: string): number {
  return a.localeCompare(b);
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    // Null prototype + dangerous-key filter: an untrusted payload cannot pollute other objects.
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort(compareKeys)) {
      if (DANGEROUS_KEYS.has(key)) {
        continue;
      }
      sorted[key] = sortValue(record[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Deep-copies a payload with the {@link DANGEROUS_KEYS} removed, so the value that is persisted equals
 * the value that is hashed. Without this an untrusted payload's `__proto__`/`constructor`/`prototype`
 * keys would be stripped from the hash (via {@link sortValue}) but written verbatim to the `jsonb`
 * column, making the stored row and its hash disagree.
 */
export function sanitizePayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePayload(item));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      if (DANGEROUS_KEYS.has(key)) {
        continue;
      }
      clean[key] = sanitizePayload(record[key]);
    }
    return clean;
  }
  return value;
}

export function computeEventHash(prevHash: string, input: EventInput): string {
  // The material format is FIXED: it is the exact byte string every persisted event's hash was
  // computed over. Re-encoding it (e.g. as a JSON array, for injectivity) changes every hash and
  // makes the existing chain fail verification at its first row — an audit-trail break, which is
  // worse than the narrow collision the re-encoding would close. A hardening here needs a versioned
  // hash scheme applied to *new* events, not a change to the format.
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

/**
 * A tip the source attests to. Internal linkage alone cannot detect a **truncated tail**: dropping the
 * last `n` events leaves a still-valid prefix, so a verifier that recomputes from genesis reports
 * "valid" for a chain an attacker shortened. When the source that served the events also reports its
 * high-water mark, pinning the last event to it turns truncation into a detected break.
 */
export interface ChainAnchor {
  /** The highest `seq` the source attests to (its high-water mark). */
  lastSeq: number;
  /**
   * The hash of that tip event, when the source records it (`event_log_tip`). With it, the check is
   * that the recorded tip is **in** the chain — that event, at that seq, with that hash — rather than
   * that it is the last row: during a rolling deploy an instance still running pre-tip code appends
   * rows without moving the tip, and those must not read as tampering. A deleted tail still removes
   * the tip event (every current append moves the tip), so it is still detected.
   */
  lastHash?: string;
}

/** Recomputes the chain from genesis; any edit breaks the hash and is detected. */
export function verifyChain(
  events: readonly ChainedEvent[],
  anchor?: ChainAnchor,
): ChainVerification {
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
  // The prefix is internally consistent. If the source named its tip, the last event must reach it —
  // otherwise the tail was removed and the remaining chain is a valid prefix of the real one.
  if (anchor !== undefined && anchor.lastHash !== undefined) {
    const tip = events.find((event) => event.seq === anchor.lastSeq);
    if (tip === undefined || tip.hash !== anchor.lastHash) {
      return { valid: false, brokenAtSeq: events[events.length - 1]?.seq ?? null };
    }
  } else if (anchor !== undefined) {
    const last = events[events.length - 1];
    if (last === undefined || last.seq !== anchor.lastSeq) {
      return { valid: false, brokenAtSeq: last?.seq ?? null };
    }
  }
  return { valid: true, brokenAtSeq: null };
}
