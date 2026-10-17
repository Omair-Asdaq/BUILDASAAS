export type InventoryErrorCode =
  | 'invalid_sku'
  | 'invalid_quantity'
  | 'duplicate'
  | 'unknown_sku'
  | 'unknown_reservation'
  | 'unknown_order'
  | 'empty_reservation'
  | 'insufficient_stock'
  | 'reservation_closed'
  | 'reservation_expired';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class InventoryError extends Error {
  readonly code: InventoryErrorCode;

  constructor(code: InventoryErrorCode, message: string) {
    super(message);
    this.name = 'InventoryError';
    this.code = code;
  }
}
