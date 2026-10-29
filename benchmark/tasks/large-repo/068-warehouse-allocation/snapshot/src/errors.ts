export type StockErrorCode =
  | 'invalid_input'
  | 'invalid_date'
  | 'invalid_quantity'
  | 'unknown_sku'
  | 'unknown_location'
  | 'unknown_warehouse'
  | 'unknown_customer'
  | 'unknown_order'
  | 'unknown_lot'
  | 'unknown_reservation'
  | 'duplicate'
  | 'insufficient_stock'
  | 'capacity_exceeded'
  | 'location_blocked'
  | 'invalid_state';

export class StockError extends Error {
  readonly code: StockErrorCode;

  constructor(code: StockErrorCode, message: string) {
    super(message);
    this.name = 'StockError';
    this.code = code;
  }
}
