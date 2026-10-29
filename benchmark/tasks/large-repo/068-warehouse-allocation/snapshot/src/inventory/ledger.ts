import { StockError } from '../errors.js';
import { compareDates } from '../util/dates.js';

export type MovementKind = 'receipt' | 'move' | 'adjustment' | 'pick' | 'ship' | 'return';

export interface Movement {
  readonly id: number;
  readonly kind: MovementKind;
  readonly sku: string;
  readonly lot: string;
  /** Where the stock left, or null when it came from outside. */
  readonly from: string | null;
  /** Where it went, or null when it left the warehouse. */
  readonly to: string | null;
  readonly quantity: number;
  readonly date: string;
  readonly reference: string;
  readonly reason: string | null;
}

/** Every stock movement, in the order recorded. */
export class Ledger {
  private readonly movements: Movement[] = [];

  record(input: Omit<Movement, 'id'>): Movement {
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new StockError('invalid_quantity', `a movement moves a positive whole number of eaches, not ${input.quantity}`);
    }
    if (input.from === null && input.to === null) {
      throw new StockError('invalid_input', 'a movement needs a source or a destination');
    }
    const movement: Movement = { ...input, id: this.movements.length + 1 };
    this.movements.push(movement);
    return movement;
  }

  all(): readonly Movement[] {
    return this.movements;
  }

  forSku(sku: string): Movement[] {
    return this.movements.filter((movement) => movement.sku === sku);
  }

  forReference(reference: string): Movement[] {
    return this.movements.filter((movement) => movement.reference === reference);
  }

  /** Movements dated from `from` to `to`, both included. */
  between(from: string, to: string): Movement[] {
    return this.movements.filter((movement) => compareDates(movement.date, from) >= 0 && compareDates(movement.date, to) <= 0);
  }

  /** On hand per `location|sku|lot`, replayed from the movements alone. */
  replay(): Map<string, number> {
    const out = new Map<string, number>();
    const add = (location: string | null, movement: Movement, sign: number) => {
      if (location === null) {
        return;
      }
      const key = `${location}|${movement.sku}|${movement.lot}`;
      const next = (out.get(key) ?? 0) + sign * movement.quantity;
      if (next === 0) {
        out.delete(key);
      } else {
        out.set(key, next);
      }
    };
    for (const movement of this.movements) {
      add(movement.from, movement, -1);
      add(movement.to, movement, 1);
    }
    return out;
  }
}
