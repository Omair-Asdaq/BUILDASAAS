import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';
import { checkDate } from '../util/dates.js';

export interface AsnLine {
  readonly line: number;
  readonly sku: string;
  readonly expected: number;
  readonly lot?: string;
  readonly expiry?: string;
  received: number;
}

export interface Asn {
  readonly id: string;
  readonly warehouse: string;
  readonly supplier: string;
  readonly expectedOn: string;
  readonly lines: AsnLine[];
  status: 'open' | 'receiving' | 'closed';
}

export interface Discrepancy {
  readonly line: number;
  readonly sku: string;
  readonly expected: number;
  readonly received: number;
  readonly kind: 'short' | 'over';
}

const books = new WeakMap<Inventory, Map<string, Asn>>();

function book(inventory: Inventory): Map<string, Asn> {
  let asns = books.get(inventory);
  if (asns === undefined) {
    asns = new Map();
    books.set(inventory, asns);
  }
  return asns;
}

/** Announces an inbound delivery. */
export function createAsn(inventory: Inventory, input: { id: string; warehouse: string; supplier: string; expectedOn: string; lines: { sku: string; expected: number; lot?: string; expiry?: string }[] }): Asn {
  inventory.warehouse(input.warehouse);
  if (book(inventory).has(input.id)) {
    throw new StockError('duplicate', `ASN ${input.id} exists`);
  }
  const lines = input.lines.map((line, index): AsnLine => {
    inventory.sku(line.sku);
    if (!Number.isInteger(line.expected) || line.expected <= 0) {
      throw new StockError('invalid_quantity', `ASN ${input.id} line ${index + 1}: expect a positive whole number`);
    }
    return { line: index + 1, sku: line.sku, expected: line.expected, lot: line.lot, expiry: line.expiry, received: 0 };
  });
  const asn: Asn = { id: input.id, warehouse: input.warehouse, supplier: input.supplier, expectedOn: checkDate(input.expectedOn), lines, status: 'open' };
  book(inventory).set(asn.id, asn);
  return asn;
}

export function getAsn(inventory: Inventory, id: string): Asn {
  const asn = book(inventory).get(id);
  if (asn === undefined) {
    throw new StockError('invalid_input', `no ASN ${id}`);
  }
  return asn;
}

/** Receives against an ASN line, up to `tolerance` (a fraction) over what was expected. */
export function receiveAsnLine(inventory: Inventory, id: string, line: number, quantity: number, location: string, date: string, tolerance = 0.1): Movement {
  const asn = getAsn(inventory, id);
  if (asn.status === 'closed') {
    throw new StockError('invalid_state', `ASN ${id} is closed`);
  }
  const entry = asn.lines.find((candidate) => candidate.line === line);
  if (entry === undefined) {
    throw new StockError('invalid_input', `ASN ${id} has no line ${line}`);
  }
  if (inventory.location(location).warehouse !== asn.warehouse) {
    throw new StockError('invalid_input', `${location} is not in ${asn.warehouse}`);
  }
  const limit = Math.floor(entry.expected * (1 + tolerance));
  if (entry.received + quantity > limit) {
    throw new StockError('invalid_quantity', `ASN ${id} line ${line} expects ${entry.expected}; at most ${limit - entry.received} more may be received`);
  }
  const movement = inventory.receive({ location, sku: entry.sku, quantity, lot: entry.lot, expiry: entry.expiry, date, reference: `asn:${id}` });
  entry.received += quantity;
  asn.status = 'receiving';
  return movement;
}

/** Closes an ASN; returns the lines received short or over. */
export function closeAsn(inventory: Inventory, id: string): Discrepancy[] {
  const asn = getAsn(inventory, id);
  asn.status = 'closed';
  return asn.lines
    .filter((line) => line.received !== line.expected)
    .map((line) => ({ line: line.line, sku: line.sku, expected: line.expected, received: line.received, kind: line.received < line.expected ? 'short' : 'over' }));
}
