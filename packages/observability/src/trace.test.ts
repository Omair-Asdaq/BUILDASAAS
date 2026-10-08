import { describe, expect, it } from 'vitest';
import { Tracer } from './index.js';

describe('run trace tree', () => {
  it('reconstructs a whole run as a single correlated trace', () => {
    let clock = 1000;
    const tracer = new Tracer(() => (clock += 10));
    const trace = tracer.startTrace('run-1');

    const workflow = trace.root('workflow', { stage: '4.2' });
    const stage = workflow.startChild('stage:4.2');
    const agent = stage.startChild('agent:architect');
    const model = agent.startChild('model_call');
    model.end();
    agent.end();
    stage.end();
    workflow.end();

    const spans = trace.spans();
    expect(spans).toHaveLength(4);
    expect(spans.every((span) => span.runId === 'run-1')).toBe(true);
    expect(spans.every((span) => span.traceId === trace.traceId)).toBe(true);
    expect(spans.every((span) => span.durationMs !== null)).toBe(true);

    const root = spans[0];
    const leaf = spans.find((span) => span.name === 'model_call');
    expect(root?.parentSpanId).toBeNull();
    expect(leaf?.parentSpanId).toBe(spans.find((span) => span.name === 'agent:architect')?.spanId);
  });

  it('scrubs secrets and PII from span attributes', () => {
    const trace = new Tracer().startTrace('run-2');
    const span = trace.root('tool:web_fetch', { apiKey: 'sk-secret-value' });
    span.setAttribute('note', 'email jane@example.com');
    span.setAttribute('authorization', 'Bearer abc.def.ghi');
    span.end();

    const record = trace.spans()[0];
    expect(record?.attributes['apiKey']).toBe('[redacted]');
    expect(record?.attributes['authorization']).toBe('[redacted]');
    expect(record?.attributes['note']).toBe('email [redacted-email]');
  });
});
