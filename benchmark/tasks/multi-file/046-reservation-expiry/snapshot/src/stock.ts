import { InventoryError } from './errors.js';

export interface StockLevel {
  readonly sku: string;
  readonly onHand: number;
  readonly reserved: number;
  readonly available: number;
}

/** On-hand and reserved units per SKU; `available` is always `onHand - reserved`, never negative. */
export class StockLevels {
  private readonly onHand = new Map<string, number>();
  private readonly reserved = new Map<string, number>();

  track(sku: string): void {
    this.onHand.set(sku, this.onHand.get(sku) ?? 0);
    this.reserved.set(sku, this.reserved.get(sku) ?? 0);
  }

  level(sku: string): StockLevel {
    const onHand = this.onHand.get(sku);
    const reserved = this.reserved.get(sku);
    if (onHand === undefined || reserved === undefined) {
      throw new InventoryError('unknown_sku', `no stock is tracked for ${sku}`);
    }
    return { sku, onHand, reserved, available: onHand - reserved };
  }

  available(sku: string): number {
    return this.level(sku).available;
  }

  receive(sku: string, quantity: number): void {
    const level = this.level(sku);
    this.onHand.set(sku, level.onHand + quantity);
  }

  /** A stock count correction; it may not take on-hand below what is reserved. */
  adjust(sku: string, delta: number): void {
    const level = this.level(sku);
    if (level.onHand + delta < level.reserved) {
      throw new InventoryError(
        'insufficient_stock',
        `${sku}: an adjustment of ${String(delta)} would leave less on hand than the ${String(level.reserved)} reserved`,
      );
    }
    this.onHand.set(sku, level.onHand + delta);
  }

  hold(sku: string, quantity: number): void {
    const level = this.level(sku);
    if (level.available < quantity) {
      throw new InventoryError(
        'insufficient_stock',
        `${sku}: ${String(quantity)} wanted, ${String(level.available)} available`,
      );
    }
    this.reserved.set(sku, level.reserved + quantity);
  }

  unhold(sku: string, quantity: number): void {
    const level = this.level(sku);
    this.reserved.set(sku, Math.max(0, level.reserved - quantity));
  }

  /** Units leave the warehouse: they were reserved, so both counts go down. */
  ship(sku: string, quantity: number): void {
    const level = this.level(sku);
    this.onHand.set(sku, level.onHand - quantity);
    this.reserved.set(sku, Math.max(0, level.reserved - quantity));
  }
}
