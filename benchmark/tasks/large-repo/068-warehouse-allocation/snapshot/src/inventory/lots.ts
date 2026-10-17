import { StockError } from '../errors.js';

export interface Lot {
  readonly sku: string;
  readonly code: string;
  /** The last day it may be used, or null. */
  readonly expiry: string | null;
  /** When it first arrived. */
  readonly receivedAt: string;
  readonly unitCost: number;
  held: boolean;
  holdReason: string | null;
}

export interface LotInput {
  sku: string;
  code: string;
  expiry: string | null;
  receivedAt: string;
  unitCost: number;
}

/** Every lot, by SKU and code. Internal lots (for SKUs not tracked by lot) are numbered `R000001` on. */
export class Lots {
  private readonly lots = new Map<string, Lot>();
  private counter = 0;

  private key(sku: string, code: string): string {
    return `${sku}|${code}`;
  }

  nextInternal(): string {
    this.counter += 1;
    return `R${String(this.counter).padStart(6, '0')}`;
  }

  /** Registers a lot, or returns it when it exists (a second receipt must agree on the expiry). */
  register(input: LotInput): Lot {
    const internal = /^R(\d{6})$/.exec(input.code);
    if (internal !== null) {
      this.counter = Math.max(this.counter, Number(internal[1]));
    }
    const existing = this.lots.get(this.key(input.sku, input.code));
    if (existing !== undefined) {
      if (existing.expiry !== input.expiry) {
        throw new StockError('invalid_input', `lot ${input.code} of ${input.sku} expires ${existing.expiry ?? 'never'}, not ${input.expiry ?? 'never'}`);
      }
      return existing;
    }
    const lot: Lot = { ...input, held: false, holdReason: null };
    this.lots.set(this.key(input.sku, input.code), lot);
    return lot;
  }

  find(sku: string, code: string): Lot | undefined {
    return this.lots.get(this.key(sku, code));
  }

  get(sku: string, code: string): Lot {
    const lot = this.find(sku, code);
    if (lot === undefined) {
      throw new StockError('unknown_lot', `no lot ${code} of ${sku}`);
    }
    return lot;
  }

  forSku(sku: string): Lot[] {
    return [...this.lots.values()].filter((lot) => lot.sku === sku).sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  }

  all(): Lot[] {
    return [...this.lots.values()];
  }

  hold(sku: string, code: string, reason: string): void {
    const lot = this.get(sku, code);
    lot.held = true;
    lot.holdReason = reason;
  }

  release(sku: string, code: string): void {
    const lot = this.get(sku, code);
    lot.held = false;
    lot.holdReason = null;
  }
}
