import { AuthzError } from './errors.js';

export type Scalar = string | number | boolean | null;
export type AttributeValue = Scalar | readonly Scalar[];
/** What describes a user or a resource: names to scalars or lists of scalars. */
export type Attributes = Readonly<Record<string, AttributeValue>>;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isScalar(value: unknown): value is Scalar {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

export function isAttributeValue(value: unknown): value is AttributeValue {
  return isScalar(value) || (Array.isArray(value) && value.every(isScalar));
}

/** Checks attributes and returns a frozen copy; refuses names that are not identifiers and values that are not scalars. */
export function checkAttributes(value: unknown, where: string): Attributes {
  if (value === undefined) {
    return Object.freeze({});
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AuthzError('invalid_attributes', `${where}: attributes must be an object`);
  }
  const out: Record<string, AttributeValue> = {};
  for (const [name, attribute] of Object.entries(value)) {
    if (!NAME.test(name)) {
      throw new AuthzError('invalid_attributes', `${where}: '${name}' is not an attribute name`);
    }
    if (!isAttributeValue(attribute)) {
      throw new AuthzError('invalid_attributes', `${where}: ${name} must be a scalar or a list of scalars`);
    }
    out[name] = Array.isArray(attribute) ? Object.freeze([...attribute]) : attribute;
  }
  return Object.freeze(out);
}

export function sameAttributes(a: Attributes, b: Attributes): boolean {
  return JSON.stringify(Object.entries(a).sort(([x], [y]) => x.localeCompare(y))) === JSON.stringify(Object.entries(b).sort(([x], [y]) => x.localeCompare(y)));
}

/** Attributes merged: `patch` wins, and a `null` in it removes the attribute. */
export function mergeAttributes(base: Attributes, patch: Attributes): Attributes {
  const out: Record<string, AttributeValue> = { ...base };
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) {
      delete out[name];
    } else {
      out[name] = value;
    }
  }
  return Object.freeze(out);
}
