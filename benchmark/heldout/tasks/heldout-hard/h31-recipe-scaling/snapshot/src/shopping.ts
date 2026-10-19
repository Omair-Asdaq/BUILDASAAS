import type { Allergen, IngredientCatalog } from './ingredients.js';
import type { RecipeBook } from './recipes.js';
import { dimensionOf } from './units.js';
import type { Unit } from './units.js';

export interface ShoppingItem {
  ingredient: string;
  /** `null` for what is not measured. */
  amount: number | null;
  unit: Unit;
}

export interface ShoppingList {
  items: ShoppingItem[];
  /** Every allergen in what the list lists (README, rule 1). */
  allergens: Allergen[];
}

/** What to buy for some recipes, as written: the same ingredient in the same unit added up. By ingredient, then unit. */
export function shoppingList(book: RecipeBook, catalog: IngredientCatalog, recipeIds: readonly string[]): ShoppingList {
  const totals = new Map<string, ShoppingItem>();
  const allergens = new Set<Allergen>();
  for (const id of recipeIds) {
    for (const line of book.get(id).lines) {
      const key = `${line.ingredient}|${line.unit}`;
      const measured = dimensionOf(line.unit) !== 'unmeasured';
      const item = totals.get(key) ?? { ingredient: line.ingredient, amount: measured ? 0 : null, unit: line.unit };
      totals.set(key, { ...item, amount: item.amount === null ? null : item.amount + line.amount });
      for (const allergen of catalog.get(line.ingredient).allergens) {
        allergens.add(allergen);
      }
    }
  }
  return {
    items: [...totals.values()].sort((a, b) =>
      a.ingredient === b.ingredient ? (a.unit < b.unit ? -1 : 1) : a.ingredient < b.ingredient ? -1 : 1,
    ),
    allergens: [...allergens].sort(),
  };
}
