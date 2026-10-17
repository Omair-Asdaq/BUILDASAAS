import { AccessError } from './errors.js';

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Ids are lowercase letters, digits and dashes, starting with a letter or digit, at most 63 long. */
export function assertId(kind: string, id: string): string {
  if (!ID.test(id)) {
    throw new AccessError('invalid_id', `${kind} id '${id}' must be lowercase letters, digits and dashes`);
  }
  return id;
}

/** The order ids are listed and compared in everywhere: plain code-unit order. */
export function byId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
