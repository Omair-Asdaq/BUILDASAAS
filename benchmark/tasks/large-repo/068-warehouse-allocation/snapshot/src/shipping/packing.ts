import type { Inventory } from '../inventory/inventory.js';

export interface Carton {
  readonly number: number;
  readonly items: { sku: string; quantity: number }[];
  grams: number;
}

/**
 * Packs items into cartons of at most `maxGrams`, first fit, heaviest units first. A unit heavier than a
 * carton goes in a carton of its own.
 */
export function cartonize(inventory: Inventory, items: readonly { sku: string; quantity: number }[], maxGrams = 20_000): Carton[] {
  const cartons: Carton[] = [];
  const sorted = [...items].sort((a, b) => inventory.sku(b.sku).unitWeightGrams - inventory.sku(a.sku).unitWeightGrams || (a.sku < b.sku ? -1 : 1));
  for (const item of sorted) {
    const weight = inventory.sku(item.sku).unitWeightGrams;
    let left = item.quantity;
    while (left > 0) {
      let carton = cartons.find((candidate) => weight === 0 || candidate.grams + weight <= maxGrams);
      if (carton === undefined) {
        carton = { number: cartons.length + 1, items: [], grams: 0 };
        cartons.push(carton);
      }
      const fits = weight === 0 ? left : Math.max(1, Math.min(left, Math.floor((maxGrams - carton.grams) / weight)));
      const existing = carton.items.find((entry) => entry.sku === item.sku);
      if (existing === undefined) {
        carton.items.push({ sku: item.sku, quantity: fits });
      } else {
        existing.quantity += fits;
      }
      carton.grams += fits * weight;
      left -= fits;
    }
  }
  return cartons;
}
