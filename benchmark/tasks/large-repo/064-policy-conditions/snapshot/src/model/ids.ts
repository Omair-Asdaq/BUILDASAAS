import { AuthzError } from '../errors.js';

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TYPE = /^[a-z][a-z0-9_-]{0,31}$/;

/** Ids are lower-case letters, digits, `.`, `_` and `-`, up to 64 characters. */
export function checkId(kind: string, id: unknown): string {
  if (typeof id !== 'string' || !ID.test(id)) {
    throw new AuthzError('invalid_id', `'${String(id)}' is not a valid ${kind} id`);
  }
  return id;
}

/** Resource types and actions are lower-case words. */
export function checkWord(kind: string, word: unknown): string {
  if (typeof word !== 'string' || !TYPE.test(word)) {
    throw new AuthzError(kind === 'action' ? 'invalid_request' : 'invalid_id', `'${String(word)}' is not a valid ${kind}`);
  }
  return word;
}

/** Numbered ids with a prefix (`b-1`, `b-2`), restartable past the highest already used. */
export class Sequence {
  private last = 0;

  constructor(private readonly prefix: string) {}

  next(): string {
    this.last += 1;
    return `${this.prefix}-${this.last}`;
  }

  /** Makes the next id higher than `id` if it is one of this sequence's. */
  saw(id: string): void {
    const match = new RegExp(`^${this.prefix}-(\\d+)$`).exec(id);
    if (match !== null) {
      this.last = Math.max(this.last, Number(match[1]));
    }
  }
}
