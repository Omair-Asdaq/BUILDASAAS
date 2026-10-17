import { WorkflowError } from '../errors.js';
import { clone } from '../json.js';
import type { JsonValue } from '../json.js';

/** A step's input built field by field from paths: `{ hotel: '$.steps.book-hotel.output.reference' }`. */
export type InputMapping = Readonly<Record<string, string>>;

export interface ParsedPath {
  readonly root: 'input' | 'steps' | 'signals';
  /** For `$.steps.<step>.output…`: the step read. */
  readonly step: string | null;
  /** The keys below the root (below `output` for a step). */
  readonly keys: readonly string[];
  readonly text: string;
}

/** What a mapping can read from. */
export interface MappingSource {
  readonly input: JsonValue;
  readonly outputs: Readonly<Record<string, JsonValue>>;
  readonly signals: Readonly<Record<string, JsonValue>>;
}

export function parsePath(text: string): ParsedPath {
  const parts = text.split('.');
  if (parts[0] !== '$' || parts.length < 2) {
    throw new WorkflowError('invalid_definition', `'${text}' is not a path starting with $.`);
  }
  const root = parts[1];
  if (root === 'input' || root === 'signals') {
    return { root, step: null, keys: parts.slice(2), text };
  }
  if (root === 'steps') {
    if (parts.length < 4 || parts[3] !== 'output') {
      throw new WorkflowError('invalid_definition', `'${text}' must read $.steps.<step>.output`);
    }
    return { root, step: parts[2] ?? null, keys: parts.slice(4), text };
  }
  throw new WorkflowError('invalid_definition', `'${text}' reads $.${root ?? ''}, which does not exist`);
}

export function parseMapping(mapping: InputMapping): ParsedPath[] {
  return Object.values(mapping).map(parsePath);
}

function dig(value: JsonValue | undefined, keys: readonly string[], text: string): JsonValue {
  let current: JsonValue | undefined = value;
  for (const key of keys) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !(key in current)) {
      if (Array.isArray(current) && /^\d+$/.test(key) && Number(key) < current.length) {
        current = current[Number(key)];
        continue;
      }
      throw new WorkflowError('invalid_input', `${text} does not resolve`);
    }
    current = current[key];
  }
  if (current === undefined) {
    throw new WorkflowError('invalid_input', `${text} does not resolve`);
  }
  return current;
}

/** The step's input: the workflow's input when there is no mapping, otherwise one field per mapped path. */
export function resolveInput(mapping: InputMapping | undefined, source: MappingSource): JsonValue {
  if (mapping === undefined) {
    return clone(source.input);
  }
  const out: Record<string, JsonValue> = {};
  for (const [field, text] of Object.entries(mapping)) {
    const path = parsePath(text);
    const base =
      path.root === 'input'
        ? source.input
        : path.root === 'signals'
          ? (source.signals as JsonValue)
          : path.step !== null && path.step in source.outputs
            ? source.outputs[path.step]
            : undefined;
    if (base === undefined) {
      throw new WorkflowError('invalid_input', `${text} reads a step that has no output`);
    }
    out[field] = clone(dig(base, path.keys, text));
  }
  return out;
}
