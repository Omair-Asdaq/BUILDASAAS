import { WorkflowError } from '../errors.js';
import type { JsonValue } from '../json.js';

/** A small JSON schema: enough to refuse a workflow input before it starts anything. */
export type Schema =
  | { readonly type: 'string'; readonly minLength?: number; readonly enum?: readonly string[] }
  | { readonly type: 'number'; readonly minimum?: number; readonly maximum?: number; readonly integer?: boolean }
  | { readonly type: 'boolean' }
  | { readonly type: 'array'; readonly items: Schema; readonly minItems?: number }
  | { readonly type: 'object'; readonly properties: Readonly<Record<string, Schema>>; readonly required?: readonly string[] };

/** Every way `value` does not match `schema`, as `path: problem`; empty when it matches. */
export function problems(schema: Schema, value: JsonValue, path = '$'): string[] {
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') {
        return [`${path}: expected a string`];
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        return [`${path}: shorter than ${schema.minLength}`];
      }
      if (schema.enum !== undefined && !schema.enum.includes(value)) {
        return [`${path}: not one of ${schema.enum.join(', ')}`];
      }
      return [];
    case 'number':
      if (typeof value !== 'number') {
        return [`${path}: expected a number`];
      }
      if (schema.integer === true && !Number.isInteger(value)) {
        return [`${path}: expected a whole number`];
      }
      if (schema.minimum !== undefined && value < schema.minimum) {
        return [`${path}: below ${schema.minimum}`];
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        return [`${path}: above ${schema.maximum}`];
      }
      return [];
    case 'boolean':
      return typeof value === 'boolean' ? [] : [`${path}: expected true or false`];
    case 'array': {
      if (!Array.isArray(value)) {
        return [`${path}: expected a list`];
      }
      const found: string[] = schema.minItems !== undefined && value.length < schema.minItems ? [`${path}: fewer than ${schema.minItems} items`] : [];
      value.forEach((item, index) => found.push(...problems(schema.items, item, `${path}[${index}]`)));
      return found;
    }
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return [`${path}: expected an object`];
      }
      const found: string[] = [];
      for (const key of schema.required ?? []) {
        if (!(key in value)) {
          found.push(`${path}.${key}: required`);
        }
      }
      for (const [key, child] of Object.entries(schema.properties)) {
        if (key in value) {
          found.push(...problems(child, value[key] as JsonValue, `${path}.${key}`));
        }
      }
      return found;
    }
  }
}

/** Input schemas per workflow; `check` refuses an input that does not match, naming every problem. */
export class InputSchemas {
  private readonly schemas = new Map<string, Schema>();

  set(workflow: string, schema: Schema): void {
    this.schemas.set(workflow, schema);
  }

  check(workflow: string, input: JsonValue): void {
    const schema = this.schemas.get(workflow);
    if (schema === undefined) {
      return;
    }
    const found = problems(schema, input);
    if (found.length > 0) {
      throw new WorkflowError('invalid_input', `${workflow} input: ${found.join('; ')}`);
    }
  }
}
