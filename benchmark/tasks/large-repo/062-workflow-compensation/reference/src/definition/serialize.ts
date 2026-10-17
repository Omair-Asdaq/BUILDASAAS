import { WorkflowError } from '../errors.js';
import { isJson } from '../json.js';
import type { JsonValue } from '../json.js';
import type { RetryPolicy, StepDefinition, WorkflowDefinition } from './types.js';

function fail(message: string): never {
  throw new WorkflowError('invalid_definition', message);
}

function retryFrom(value: unknown, where: string): RetryPolicy | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || typeof value !== 'object') {
    fail(`${where}: retry must be an object`);
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.maxAttempts !== 'number' || typeof raw.initialDelayMs !== 'number' || (raw.backoff !== 'fixed' && raw.backoff !== 'exponential')) {
    fail(`${where}: retry needs maxAttempts, initialDelayMs and backoff`);
  }
  return {
    maxAttempts: raw.maxAttempts,
    initialDelayMs: raw.initialDelayMs,
    backoff: raw.backoff,
    ...(typeof raw.maxDelayMs === 'number' ? { maxDelayMs: raw.maxDelayMs } : {}),
    ...(Array.isArray(raw.nonRetryable) ? { nonRetryable: raw.nonRetryable.map(String) } : {}),
  };
}

function stepFrom(value: unknown, index: number): StepDefinition {
  if (value === null || typeof value !== 'object') {
    fail(`step ${index + 1} must be an object`);
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.name !== 'string') {
    fail(`step ${index + 1} needs a name`);
  }
  if (raw.kind === 'wait') {
    if (typeof raw.signal !== 'string') {
      fail(`wait step ${raw.name} needs a signal`);
    }
    return { kind: 'wait', name: raw.name, signal: raw.signal };
  }
  if (raw.kind !== 'task' || typeof raw.handler !== 'string') {
    fail(`step ${raw.name} must be a task with a handler or a wait with a signal`);
  }
  const retry = retryFrom(raw.retry, `step ${raw.name}`);
  const compensationRetry = retryFrom(raw.compensationRetry, `step ${raw.name} compensationRetry`);
  if (raw.compensate !== undefined && typeof raw.compensate !== 'string') {
    fail(`step ${raw.name}: compensate must name a handler`);
  }
  const input = raw.input;
  if (input !== undefined && (input === null || typeof input !== 'object' || Object.values(input).some((path) => typeof path !== 'string'))) {
    fail(`step ${raw.name}: input must map field names to paths`);
  }
  return {
    kind: 'task',
    name: raw.name,
    handler: raw.handler,
    ...(input === undefined ? {} : { input: input as Record<string, string> }),
    ...(retry === undefined ? {} : { retry }),
    ...(typeof raw.timeoutMs === 'number' ? { timeoutMs: raw.timeoutMs } : {}),
    ...(typeof raw.compensate === 'string' ? { compensate: raw.compensate } : {}),
    ...(compensationRetry === undefined ? {} : { compensationRetry }),
  };
}

/** A definition from its JSON form (as `definitionToJson` writes it), refusing anything malformed. */
export function definitionFromJson(value: JsonValue): WorkflowDefinition {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('a definition must be an object');
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.name !== 'string' || typeof raw.version !== 'number' || !Array.isArray(raw.steps)) {
    fail('a definition needs a name, a version and steps');
  }
  const defaultRetry = retryFrom(raw.defaultRetry, 'defaultRetry');
  return {
    name: raw.name,
    version: raw.version,
    steps: raw.steps.map(stepFrom),
    ...(defaultRetry === undefined ? {} : { defaultRetry }),
  };
}

export function definitionToJson(definition: WorkflowDefinition): JsonValue {
  const json = JSON.parse(JSON.stringify(definition)) as unknown;
  if (!isJson(json)) {
    fail('a definition did not turn into JSON');
  }
  return json;
}
