import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import { availableToPromise } from '../reports/atp.js';
import { confirmPick } from '../picking/confirm.js';
import { pickList, formatPickList } from '../picking/pick-list.js';
import { formatQuantity } from '../model/sku.js';

export interface TerminalResult {
  readonly ok: boolean;
  readonly output: string;
}

function whole(text: string | undefined, what: string): number {
  if (text === undefined || !/^-?\d+$/.test(text)) {
    throw new StockError('invalid_input', `${what} must be a whole number`);
  }
  return Number(text);
}

/**
 * The handheld terminal's one-line commands, dated `today`:
 * `RCV <location> <sku> <qty> [lot] [expiry]`, `MOV <sku> <lot> <from> <to> <qty>`,
 * `ADJ <location> <sku> <lot> <delta> <reason...>`, `ATP <sku>`, `PICKS [order]`, `PICK <reservation> <qty>`,
 * `HOLD <sku> <lot> <reason...>`, `LOC <location>`.
 */
export function terminal(inventory: Inventory, line: string, today: string): TerminalResult {
  const [verb = '', ...args] = line.trim().split(/\s+/);
  try {
    switch (verb.toUpperCase()) {
      case 'RCV': {
        const [location, sku, quantity, lot, expiry] = args;
        const movement = inventory.receive({ location: location ?? '', sku: sku ?? '', quantity: whole(quantity, 'the quantity'), lot, expiry, date: today, reference: 'terminal' });
        return { ok: true, output: `received ${formatQuantity(inventory.sku(movement.sku), movement.quantity)} of ${movement.sku} lot ${movement.lot} at ${movement.to}` };
      }
      case 'MOV': {
        const [sku, lot, from, to, quantity] = args;
        inventory.move({ sku: sku ?? '', lot: lot ?? '', from: from ?? '', to: to ?? '', quantity: whole(quantity, 'the quantity'), date: today, reference: 'terminal' });
        return { ok: true, output: `moved ${quantity} of ${sku} from ${from} to ${to}` };
      }
      case 'ADJ': {
        const [location, sku, lot, delta, ...reason] = args;
        const result = inventory.adjust({ location: location ?? '', sku: sku ?? '', lot: lot ?? '', delta: whole(delta, 'the change'), date: today, reason: reason.join(' ') || 'terminal' });
        return { ok: true, output: `adjusted ${sku} at ${location} by ${delta}${result.released.length > 0 ? `; released ${result.released.length} reservation(s)` : ''}` };
      }
      case 'ATP': {
        const rows = availableToPromise(inventory, args[0] ?? '', { date: today });
        return { ok: true, output: rows.map((row) => `${row.warehouse}: ${row.available} available of ${row.onHand}`).join('\n') };
      }
      case 'PICKS':
        return { ok: true, output: formatPickList(pickList(inventory, args[0] === undefined ? undefined : [args[0]])) };
      case 'PICK': {
        const result = confirmPick(inventory, whole(args[0], 'the reservation'), whole(args[1], 'the quantity'), today);
        return { ok: true, output: result.short > 0 ? `picked with ${result.short} short` : 'picked' };
      }
      case 'HOLD': {
        const [sku, lot, ...reason] = args;
        inventory.lots.hold(sku ?? '', lot ?? '', reason.join(' ') || 'terminal');
        return { ok: true, output: `held ${sku} lot ${lot}` };
      }
      case 'LOC': {
        const location = inventory.location(args[0] ?? '');
        const lines = inventory.stock.list({ location: location.code }).map((balance) => `${balance.sku} ${balance.lot} ${formatQuantity(inventory.sku(balance.sku), balance.quantity)}`);
        return { ok: true, output: [`${location.code} (${location.kind}${location.blocked ? ', blocked' : ''})`, ...lines].join('\n') };
      }
      default:
        throw new StockError('invalid_input', `unknown command '${verb}'`);
    }
  } catch (error) {
    if (error instanceof StockError) {
      return { ok: false, output: `${error.code}: ${error.message}` };
    }
    throw error;
  }
}
