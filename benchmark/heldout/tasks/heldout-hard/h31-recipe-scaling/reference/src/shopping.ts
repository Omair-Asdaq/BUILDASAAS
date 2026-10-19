import { gramsOf } from './ingredients.js';
import type { Allergen, IngredientCatalog } from './ingredients.js';
import { scaledLines } from './recipes.js';
import type { RecipeBook } from './recipes.js';
import { kitchenRound } from './rounding.js';
import { LIST_UNIT, convert, dimensionOf } from './units.js';
import type { Unit } from './units.js';

export interface ShoppingItem {
  ingredient: string;
  /** `null` for what is not measured. */
  amount: number | null;
  unit: Unit;
}

export interface ShoppingList {
  items: ShoppingItem[];
  /** Every allergen in what the list lists (README, rule 1): never left out. */
  allergens: Allergen[];
}

/** A recipe as written, or scaled to a number of servings. */
export type ShoppingEntry = string | { recipeId: string; servings: number };

/**
 * What to buy for some recipes (README, "Shopping lists"): each ingredient added up exactly across them, in grams,
 * millilitres or pieces — by weight, through its density, when it is both weighed and measured by volume — and
 * each total kitchen-rounded once. Its allergens are always listed (README, rule 1). By ingredient, then unit.
 */
export function shoppingList(book: RecipeBook, catalog: IngredientCatalog, entries: readonly ShoppingEntry[]): ShoppingList {
  const exact = new Map<string, Map<Unit, number | null>>();
  const allergens = new Set<Allergen>();
  for (const entry of entries) {
    const recipe = book.get(typeof entry === 'string' ? entry : entry.recipeId);
    const lines = typeof entry === 'string' ? recipe.lines : scaledLines(recipe, entry.servings);
    for (const line of lines) {
      const totals = exact.get(line.ingredient) ?? new Map<Unit, number | null>();
      const dimension = dimensionOf(line.unit);
      if (dimension === 'unmeasured') {
        totals.set(line.unit, null);
      } else {
        const unit = LIST_UNIT[dimension];
        totals.set(unit, ((totals.get(unit) ?? 0) as number) + convert(line.amount, line.unit, unit));
      }
      exact.set(line.ingredient, totals);
      for (const allergen of catalog.get(line.ingredient).allergens) {
        allergens.add(allergen);
      }
    }
  }
  const items: ShoppingItem[] = [];
  for (const [ingredient, totals] of exact) {
    const volume = totals.get('ml');
    const grams = totals.get('g');
    if (typeof volume === 'number' && typeof grams === 'number') {
      const weighed = gramsOf(catalog.get(ingredient), volume);
      if (weighed !== null) {
        totals.set('g', grams + weighed);
        totals.delete('ml');
      }
    }
    for (const [unit, amount] of totals) {
      items.push({ ingredient, unit, amount: amount === null ? null : kitchenRound(amount, unit) });
    }
  }
  return {
    items: items.sort((a, b) =>
      a.ingredient === b.ingredient ? (a.unit < b.unit ? -1 : 1) : a.ingredient < b.ingredient ? -1 : 1,
    ),
    allergens: [...allergens].sort(),
  };
}
