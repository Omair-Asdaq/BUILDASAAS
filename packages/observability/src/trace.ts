import { randomUUID } from 'node:crypto';

import { scrubAttributes, scrubValue } from './scrub.js';

export type SpanStatus = 'ok' | 'error';

/** One span in the run trace tree: workflow → stage → agent → tool → model call. */
export interface SpanRecord {
  spanId: string;
  parentSpanId: string | null;
  traceId: string;
  runId: string;
  name: string;
  start: number;
  end: number | null;
  durationMs: number | null;
  status: SpanStatus;
  attributes: Record<string, unknown>;
}

export interface Span {
  readonly spanId: string;
  startChild(name: string, attributes?: Record<string, unknown>): Span;
  setAttribute(key: string, value: unknown): void;
  setError(message: string): void;
  end(): void;
}

/** All spans for a single run, correlated by `runId` and reconstructable as one trace. */
export class Trace {
  readonly traceId = randomUUID();
  private readonly records: SpanRecord[] = [];

  constructor(
    readonly runId: string,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  now(): number {
    return this.clock();
  }

  add(record: SpanRecord): void {
    // A caller can hand a record straight in (e.g. a foreign adapter), so the scrubbing the span
    // constructor applies must happen here too: telemetry is scrubbed before it is stored, and that
    // rule cannot depend on which path the record took in.
    record.name = scrubValue(record.name) as string;
    record.attributes = scrubAttributes(record.attributes);
    this.records.push(record);
  }

  root(name: string, attributes: Record<string, unknown> = {}): Span {
    return new SpanImpl(this, null, name, attributes);
  }

  spans(): readonly SpanRecord[] {
    return [...this.records].sort((a, b) => a.start - b.start);
  }

  get size(): number {
    return this.records.length;
  }
}

export class Tracer {
  constructor(private readonly clock: () => number = () => Date.now()) {}

  startTrace(runId: string): Trace {
    return new Trace(runId, this.clock);
  }
}

class SpanImpl implements Span {
  readonly spanId = randomUUID();
  private readonly record: SpanRecord;

  constructor(
    private readonly trace: Trace,
    parentSpanId: string | null,
    name: string,
    attributes: Record<string, unknown>,
  ) {
    this.record = {
      spanId: this.spanId,
      parentSpanId,
      traceId: this.trace.traceId,
      runId: this.trace.runId,
      // Span names are caller-supplied and have leaked secrets before (a URL with a token in it), so
      // they are scrubbed like any other telemetry before they are stored.
      name: scrubValue(name) as string,
      start: this.trace.now(),
      end: null,
      durationMs: null,
      status: 'ok',
      attributes: scrubAttributes(attributes),
    };
    this.trace.add(this.record);
  }

  startChild(name: string, attributes: Record<string, unknown> = {}): Span {
    return new SpanImpl(this.trace, this.spanId, name, attributes);
  }

  setAttribute(key: string, value: unknown): void {
    this.record.attributes[key] = scrubAttributes({ [key]: value })[key];
  }

  setError(message: string): void {
    this.record.status = 'error';
    this.record.attributes['error.message'] = scrubValue(message);
  }

  end(): void {
    const at = this.trace.now();
    this.record.end = at;
    this.record.durationMs = at - this.record.start;
  }
}
