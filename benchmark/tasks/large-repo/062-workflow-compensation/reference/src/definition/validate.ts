import { WorkflowError } from '../errors.js';
import { parseMapping } from '../io/input-mapping.js';
import type { HandlerRegistry } from '../registry/handlers.js';
import type { RetryPolicy, WorkflowDefinition } from './types.js';

const NAME = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/;

function fail(definition: WorkflowDefinition, message: string): never {
  throw new WorkflowError('invalid_definition', `${definition.name} v${definition.version}: ${message}`);
}

export function validateRetry(definition: WorkflowDefinition, where: string, policy: RetryPolicy): void {
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) {
    fail(definition, `${where}: maxAttempts must be a whole number of at least 1`);
  }
  if (!Number.isFinite(policy.initialDelayMs) || policy.initialDelayMs < 0) {
    fail(definition, `${where}: initialDelayMs must be zero or more`);
  }
  if (policy.maxDelayMs !== undefined && policy.maxDelayMs < policy.initialDelayMs) {
    fail(definition, `${where}: maxDelayMs is below initialDelayMs`);
  }
  if (policy.backoff !== 'fixed' && policy.backoff !== 'exponential') {
    fail(definition, `${where}: unknown backoff '${String(policy.backoff)}'`);
  }
}

/**
 * Everything that can be checked before an instance exists: names, handlers, signals, retry policies and
 * input mappings. A step's mapping may only read steps that come before it.
 */
export function validateDefinition(definition: WorkflowDefinition, handlers: HandlerRegistry): void {
  if (!NAME.test(definition.name)) {
    fail(definition, 'a workflow name is lower-case words joined by dashes or dots');
  }
  if (!Number.isInteger(definition.version) || definition.version < 1) {
    fail(definition, 'the version must be a whole number of at least 1');
  }
  if (definition.steps.length === 0) {
    fail(definition, 'a workflow needs at least one step');
  }
  if (definition.defaultRetry !== undefined) {
    validateRetry(definition, 'defaultRetry', definition.defaultRetry);
  }
  const seen = new Set<string>();
  for (const step of definition.steps) {
    if (!NAME.test(step.name)) {
      fail(definition, `step name '${step.name}' is not lower-case words joined by dashes`);
    }
    if (seen.has(step.name)) {
      fail(definition, `step ${step.name} appears twice`);
    }
    if (step.kind === 'task') {
      if (!handlers.has(step.handler)) {
        throw new WorkflowError('unknown_handler', `${definition.name}: step ${step.name} uses unknown handler ${step.handler}`);
      }
      if (step.compensate !== undefined && !handlers.has(step.compensate)) {
        throw new WorkflowError('unknown_handler', `${definition.name}: step ${step.name} is compensated by unknown handler ${step.compensate}`);
      }
      if (step.retry !== undefined) {
        validateRetry(definition, `step ${step.name}`, step.retry);
      }
      if (step.compensationRetry !== undefined) {
        validateRetry(definition, `step ${step.name} compensationRetry`, step.compensationRetry);
      }
      if (step.timeoutMs !== undefined && (!Number.isFinite(step.timeoutMs) || step.timeoutMs <= 0)) {
        fail(definition, `step ${step.name}: timeoutMs must be positive`);
      }
      if (step.input !== undefined) {
        for (const path of parseMapping(step.input)) {
          if (path.root === 'steps' && !seen.has(path.step ?? '')) {
            fail(definition, `step ${step.name} reads step ${path.step ?? '?'}, which does not run before it`);
          }
        }
      }
    } else if (step.signal.trim() === '') {
      fail(definition, `wait step ${step.name} needs a signal name`);
    }
    seen.add(step.name);
  }
}
