import { WorkflowError } from '../errors.js';
import { stableStringify } from '../json.js';
import type { JsonValue } from '../json.js';
import type { WorkflowInstance } from '../runtime/instance.js';
import type { WorkflowStore } from '../store/store.js';

export type Operator = '==' | '!=' | '>' | '>=' | '<' | '<=' | 'contains';

export interface Predicate {
  /** `$.input.customer`, `$.output.total`, `$.steps.<step>.output.reference`. */
  readonly path: string;
  readonly op: Operator;
  readonly value: JsonValue;
}

/** Parses `$.input.customer == "acme"`: a path, an operator and a JSON value. */
export function parsePredicate(text: string): Predicate {
  const match = /^\s*(\$[\w.-]*)\s*(==|!=|>=|<=|>|<|contains)\s*(.+?)\s*$/.exec(text);
  if (match === null) {
    throw new WorkflowError('invalid_input', `'${text}' is not <path> <operator> <json value>`);
  }
  let value: JsonValue;
  try {
    value = JSON.parse(match[3] as string) as JsonValue;
  } catch {
    throw new WorkflowError('invalid_input', `'${match[3] ?? ''}' is not a JSON value`);
  }
  return { path: match[1] as string, op: match[2] as Operator, value };
}

function read(instance: WorkflowInstance, path: string): JsonValue | undefined {
  const parts = path.split('.');
  if (parts[0] !== '$') {
    return undefined;
  }
  let current: JsonValue | undefined;
  let keys: string[];
  if (parts[1] === 'input') {
    current = instance.input;
    keys = parts.slice(2);
  } else if (parts[1] === 'output') {
    current = instance.output;
    keys = parts.slice(2);
  } else if (parts[1] === 'steps' && parts[3] === 'output') {
    current = instance.steps.find((step) => step.name === parts[2])?.output ?? undefined;
    keys = parts.slice(4);
  } else {
    return undefined;
  }
  for (const key of keys) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = Array.isArray(current) ? current[Number(key)] : current[key];
  }
  return current;
}

export function test(instance: WorkflowInstance, predicate: Predicate): boolean {
  const actual = read(instance, predicate.path);
  if (actual === undefined) {
    return false;
  }
  switch (predicate.op) {
    case '==':
      return stableStringify(actual) === stableStringify(predicate.value);
    case '!=':
      return stableStringify(actual) !== stableStringify(predicate.value);
    case 'contains':
      if (typeof actual === 'string' && typeof predicate.value === 'string') {
        return actual.includes(predicate.value);
      }
      return Array.isArray(actual) && actual.some((item) => stableStringify(item) === stableStringify(predicate.value));
    default: {
      if (typeof actual !== typeof predicate.value || (typeof actual !== 'number' && typeof actual !== 'string')) {
        return false;
      }
      const left = actual as number | string;
      const right = predicate.value as number | string;
      return predicate.op === '>' ? left > right : predicate.op === '>=' ? left >= right : predicate.op === '<' ? left < right : left <= right;
    }
  }
}

/** The instances every predicate holds for. */
export function search(store: WorkflowStore, predicates: readonly (Predicate | string)[]): WorkflowInstance[] {
  const parsed = predicates.map((predicate) => (typeof predicate === 'string' ? parsePredicate(predicate) : predicate));
  return store.list().filter((instance) => parsed.every((predicate) => test(instance, predicate)));
}
