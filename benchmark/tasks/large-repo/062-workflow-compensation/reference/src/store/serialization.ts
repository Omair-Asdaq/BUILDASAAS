import { WorkflowError } from '../errors.js';
import { isJson } from '../json.js';
import { INSTANCE_STATUSES } from '../runtime/instance.js';
import type { WorkflowInstance } from '../runtime/instance.js';

/** An instance as the store keeps it: text, so nothing a caller holds can reach the stored copy. */
export function toRecord(instance: WorkflowInstance): string {
  return JSON.stringify(instance);
}

function fail(message: string): never {
  throw new WorkflowError('invalid_record', message);
}

/** Reads a stored record back, refusing one that is not an instance this engine can run. */
export function fromRecord(text: string): WorkflowInstance {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('a stored record is not JSON');
  }
  if (parsed === null || typeof parsed !== 'object') {
    fail('a stored record is not an object');
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id === '') {
    fail('a stored instance has no id');
  }
  if (!INSTANCE_STATUSES.includes(record.status as WorkflowInstance['status'])) {
    fail(`instance ${record.id}: unknown status ${String(record.status)}`);
  }
  if (!Array.isArray(record.steps) || !Array.isArray(record.completed)) {
    fail(`instance ${record.id}: steps and completed must be lists`);
  }
  if (typeof record.cursor !== 'number' || record.cursor < 0 || record.cursor > record.steps.length) {
    fail(`instance ${record.id}: cursor ${String(record.cursor)} is out of range`);
  }
  if (!isJson(record.input as unknown) || !isJson(record.signals as unknown)) {
    fail(`instance ${record.id}: input and signals must be JSON`);
  }
  const definition = record.definition as { name?: unknown; version?: unknown } | undefined;
  if (typeof definition?.name !== 'string' || typeof definition.version !== 'number') {
    fail(`instance ${record.id}: no definition reference`);
  }
  // Records saved before compensations existed have neither field.
  const compensation = record.compensation ?? null;
  if (compensation !== null) {
    const summary = compensation as Record<string, unknown>;
    if (typeof summary.reason !== 'string' || !Array.isArray(summary.compensated) || !Array.isArray(summary.skipped)) {
      fail(`instance ${record.id}: a compensation needs a reason and the steps compensated and skipped`);
    }
  }
  record.compensation = compensation;
  for (const step of record.steps as Record<string, unknown>[]) {
    step.compensationAttempts ??= 0;
  }
  return record as unknown as WorkflowInstance;
}
