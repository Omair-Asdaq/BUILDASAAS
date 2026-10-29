import { describe, expect, it } from 'vitest';
import { HandlerRegistry } from '../registry/handlers.js';
import { DefinitionRegistry } from '../registry/definitions.js';
import { workflow } from './builder.js';
import { dataFlow, unreadOutputs } from './graph.js';
import { approvalFlow } from './templates.js';
import { retryOf } from './types.js';
import { validateDefinition } from './validate.js';

function registry(...names: string[]): HandlerRegistry {
  const handlers = new HandlerRegistry();
  for (const name of names) {
    handlers.register(name, () => null);
  }
  return handlers;
}

describe('definitions', () => {
  it('builds steps with their options, and falls back to the default retry policy', () => {
    const policy = { maxAttempts: 3, initialDelayMs: 5, backoff: 'fixed' as const };
    const definition = workflow('shop').version(2).retry(policy).task('pick', 'pick', { timeoutMs: 50 }).wait('paid', 'payment').build();
    expect(definition).toMatchObject({ name: 'shop', version: 2, defaultRetry: policy });
    expect(definition.steps[0]).toEqual({ kind: 'task', name: 'pick', handler: 'pick', timeoutMs: 50 });
    const step = definition.steps[0];
    expect(step?.kind === 'task' ? retryOf(definition, step) : null).toEqual(policy);
  });

  it('refuses a step whose handler is not registered', () => {
    expect(() => validateDefinition(workflow('w').task('a', 'missing').build(), registry())).toThrow(
      expect.objectContaining({ code: 'unknown_handler' }),
    );
  });

  it('refuses a mapping that reads a step that has not run yet', () => {
    const definition = workflow('w').task('a', 'h', { input: { x: '$.steps.b.output' } }).task('b', 'h').build();
    expect(() => validateDefinition(definition, registry('h'))).toThrow(expect.objectContaining({ code: 'invalid_definition' }));
  });

  it('refuses a retry policy with no attempts', () => {
    const definition = workflow('w').task('a', 'h', { retry: { maxAttempts: 0, initialDelayMs: 0, backoff: 'fixed' } }).build();
    expect(() => validateDefinition(definition, registry('h'))).toThrow(/maxAttempts/);
  });

  it('starts the highest registered version by default', () => {
    const definitions = new DefinitionRegistry(registry('h'));
    definitions.register(workflow('w').task('a', 'h').build());
    definitions.register(workflow('w').version(3).task('a', 'h').build());
    expect(definitions.get('w').version).toBe(3);
    expect(definitions.versions('w')).toEqual([1, 3]);
  });

  it('works out which step reads which', () => {
    const definition = approvalFlow('approve', { prepare: 'p', execute: 'e' });
    expect(dataFlow(definition).reads.execute).toEqual(['prepare']);
    expect(dataFlow(definition).signals.execute).toEqual(['approved']);
    expect(unreadOutputs(workflow('w').task('a', 'h').task('b', 'h').build())).toEqual(['a']);
  });
});
