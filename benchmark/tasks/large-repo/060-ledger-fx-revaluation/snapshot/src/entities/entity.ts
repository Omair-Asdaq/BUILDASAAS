import { isKnownCurrency } from '../currency.js';
import { ensure } from '../errors.js';

/** A legal entity of the group: its books are kept in its functional currency. */
export interface Entity {
  readonly id: string;
  readonly name: string;
  readonly functionalCurrency: string;
}

export interface EntityInput {
  id: string;
  name: string;
  functionalCurrency: string;
}

const ID = /^[a-z][a-z0-9-]{1,31}$/;

export function makeEntity(input: EntityInput): Entity {
  ensure(ID.test(input.id), 'invalid_account', `entity id '${input.id}' must be lower-case letters, digits and dashes`);
  ensure(input.name.trim() !== '', 'invalid_account', 'an entity needs a name');
  ensure(
    isKnownCurrency(input.functionalCurrency),
    'unknown_currency',
    `unknown functional currency '${input.functionalCurrency}'`,
  );
  return { id: input.id, name: input.name.trim(), functionalCurrency: input.functionalCurrency };
}
