import { StockError } from '../errors.js';
import { allocateAll, allocateOrder, cancelOrder, reallocate, releaseOrder } from '../allocation/allocate.js';
import type { AdjustInput, Inventory, MoveInput, ReceiveInput } from '../inventory/inventory.js';
import type { OrderInput } from '../orders/order.js';
import { confirmPick } from '../picking/confirm.js';
import { availableToPromise } from '../reports/atp.js';
import { shipOrder } from '../shipping/shipping.js';

export type Command =
  | { readonly type: 'receive'; readonly input: ReceiveInput }
  | { readonly type: 'move'; readonly input: MoveInput }
  | { readonly type: 'adjust'; readonly input: AdjustInput }
  | { readonly type: 'order'; readonly input: OrderInput }
  | { readonly type: 'allocate'; readonly order?: string; readonly orders?: readonly string[] }
  | { readonly type: 'reallocate'; readonly order: string }
  | { readonly type: 'release'; readonly order: string }
  | { readonly type: 'cancel'; readonly order: string }
  | { readonly type: 'pick'; readonly reservation: number; readonly picked: number; readonly date: string }
  | { readonly type: 'ship'; readonly order: string; readonly date: string }
  | { readonly type: 'hold'; readonly sku: string; readonly lot: string; readonly reason: string }
  | { readonly type: 'unhold'; readonly sku: string; readonly lot: string }
  | { readonly type: 'block'; readonly location: string }
  | { readonly type: 'unblock'; readonly location: string }
  | { readonly type: 'atp'; readonly sku: string; readonly warehouse?: string; readonly date?: string };

export type CommandResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

function run(inventory: Inventory, command: Command): unknown {
  switch (command.type) {
    case 'receive':
      return inventory.receive(command.input);
    case 'move':
      return inventory.move(command.input);
    case 'adjust':
      return inventory.adjust(command.input);
    case 'order':
      return inventory.addOrder(command.input);
    case 'allocate':
      return command.order === undefined ? allocateAll(inventory, command.orders) : allocateOrder(inventory, command.order);
    case 'reallocate':
      return reallocate(inventory, command.order);
    case 'release':
      return releaseOrder(inventory, command.order);
    case 'cancel':
      return cancelOrder(inventory, command.order);
    case 'pick':
      return confirmPick(inventory, command.reservation, command.picked, command.date);
    case 'ship':
      return shipOrder(inventory, command.order, command.date);
    case 'hold':
      inventory.lots.hold(command.sku, command.lot, command.reason);
      return null;
    case 'unhold':
      inventory.lots.release(command.sku, command.lot);
      return null;
    case 'block':
      inventory.location(command.location).blocked = true;
      return null;
    case 'unblock':
      inventory.location(command.location).blocked = false;
      return null;
    case 'atp':
      return availableToPromise(inventory, command.sku, { warehouse: command.warehouse, date: command.date });
  }
}

/** Runs a command; a stockroom error becomes a failed result instead of a throw. */
export function execute(inventory: Inventory, command: Command): CommandResult {
  try {
    return { ok: true, value: run(inventory, command) };
  } catch (error) {
    if (error instanceof StockError) {
      return { ok: false, error: { code: error.code, message: error.message } };
    }
    throw error;
  }
}

/** Runs commands in order, stopping at the first that fails (its result is the last one). */
export function executeAll(inventory: Inventory, commands: readonly Command[]): CommandResult[] {
  const results: CommandResult[] = [];
  for (const command of commands) {
    const result = execute(inventory, command);
    results.push(result);
    if (!result.ok) {
      break;
    }
  }
  return results;
}
