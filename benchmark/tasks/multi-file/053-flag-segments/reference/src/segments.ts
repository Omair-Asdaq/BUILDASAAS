import { matches, validateCondition, type Condition } from './conditions.js';
import type { EvaluationContext } from './context.js';
import { FlagError } from './errors.js';
import { assertKey } from './flags.js';

/** A named audience that rules can share. */
export interface Segment {
  readonly key: string;
  readonly description: string;
  /** Every one must match, for a user not listed in `included` or `excluded`. */
  readonly conditions: readonly Condition[];
  /** User keys always in the segment. */
  readonly included: readonly string[];
  /** User keys never in it, unless also included. */
  readonly excluded: readonly string[];
  /** 1 when created, and one more with every update. */
  readonly version: number;
}

export interface SegmentDefinition {
  readonly description?: string;
  readonly conditions?: readonly Condition[];
  readonly included?: readonly string[];
  readonly excluded?: readonly string[];
}

/** A checked segment from a definition. */
export function buildSegment(key: string, definition: SegmentDefinition, version: number): Segment {
  assertKey(key);
  const conditions = [...(definition.conditions ?? [])];
  for (const condition of conditions) {
    validateCondition(condition);
  }
  return {
    key,
    description: definition.description ?? '',
    conditions,
    included: [...(definition.included ?? [])],
    excluded: [...(definition.excluded ?? [])],
    version,
  };
}

/** Included users are in; excluded users are out; anyone else is in when there are conditions and all match. */
export function isMember(segment: Segment, context: EvaluationContext): boolean {
  if (segment.included.includes(context.key)) {
    return true;
  }
  if (segment.excluded.includes(context.key)) {
    return false;
  }
  return segment.conditions.length > 0 && segment.conditions.every((condition) => matches(condition, context));
}

const byKey = (a: Segment, b: Segment): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export class SegmentStore {
  private readonly segments = new Map<string, Segment>();

  add(segment: Segment): Segment {
    if (this.segments.has(segment.key)) {
      throw new FlagError('duplicate_segment', `there is already a segment '${segment.key}'`);
    }
    this.segments.set(segment.key, segment);
    return segment;
  }

  get(key: string): Segment {
    const segment = this.segments.get(key);
    if (segment === undefined) {
      throw new FlagError('unknown_segment', `there is no segment '${key}'`);
    }
    return segment;
  }

  find(key: string): Segment | undefined {
    return this.segments.get(key);
  }

  has(key: string): boolean {
    return this.segments.has(key);
  }

  put(segment: Segment): void {
    this.segments.set(segment.key, segment);
  }

  delete(key: string): void {
    this.segments.delete(key);
  }

  /** Every segment, by key. */
  list(): Segment[] {
    return [...this.segments.values()].sort(byKey);
  }

  replaceAll(segments: readonly Segment[]): void {
    this.segments.clear();
    for (const segment of segments) {
      this.segments.set(segment.key, segment);
    }
  }
}
