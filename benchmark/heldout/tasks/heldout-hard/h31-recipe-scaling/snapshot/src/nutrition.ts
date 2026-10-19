import type { IngredientCatalog } from './ingredients.js';
import type { Recipe, RecipeLine } from './recipes.js';
import { UNITS, dimensionOf } from './units.js';

export interface Nutrients {
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
}

/** Per 100 g, for the standard pantry. */
export const PER_100G: Readonly<Record<string, Nutrients>> = {
  butter: { kcal: 717, proteinG: 0.9, fatG: 81, carbsG: 0.1 },
  egg: { kcal: 143, proteinG: 12.6, fatG: 9.5, carbsG: 0.7 },
  flour: { kcal: 364, proteinG: 10, fatG: 1, carbsG: 76 },
  honey: { kcal: 304, proteinG: 0.3, fatG: 0, carbsG: 82 },
  milk: { kcal: 61, proteinG: 3.2, fatG: 3.3, carbsG: 4.8 },
  oats: { kcal: 389, proteinG: 16.9, fatG: 6.9, carbsG: 66 },
  rice: { kcal: 360, proteinG: 6.6, fatG: 0.6, carbsG: 79 },
  'olive oil': { kcal: 884, proteinG: 0, fatG: 100, carbsG: 0 },
  sugar: { kcal: 387, proteinG: 0, fatG: 0, carbsG: 100 },
  salt: { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 },
  water: { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 },
};

/** What one piece weighs, in grams, for what is counted. */
export const PIECE_GRAMS: Readonly<Record<string, number>> = { egg: 50 };

/** A line's weight in grams: weighed; by volume, through a density; counted, by a piece's weight; else `null`. */
function gramsOfLine(catalog: IngredientCatalog, line: RecipeLine): number | null {
  const dimension = dimensionOf(line.unit);
  if (dimension === 'mass') {
    return line.amount * UNITS[line.unit].factor;
  }
  if (dimension === 'volume') {
    const density = catalog.get(line.ingredient).densityGPerMl;
    return density === null ? null : line.amount * UNITS[line.unit].factor * density;
  }
  const piece = PIECE_GRAMS[line.ingredient];
  return dimension === 'count' && piece !== undefined ? line.amount * piece : null;
}

export interface NutritionFacts {
  perServing: Nutrients;
  /** Ingredients left out of the sums: no weight could be known, or no nutrition data. */
  unknown: string[];
}

/** What a serving of a recipe holds, kcal to the whole one and the rest to a tenth of a gram. */
export function nutritionOf(recipe: Recipe, catalog: IngredientCatalog): NutritionFacts {
  const total: Nutrients = { kcal: 0, proteinG: 0, fatG: 0, carbsG: 0 };
  const unknown = new Set<string>();
  for (const line of recipe.lines) {
    if (dimensionOf(line.unit) === 'unmeasured') {
      continue;
    }
    const grams = gramsOfLine(catalog, line);
    const per100 = PER_100G[line.ingredient];
    if (grams === null || per100 === undefined) {
      unknown.add(line.ingredient);
      continue;
    }
    for (const key of ['kcal', 'proteinG', 'fatG', 'carbsG'] as const) {
      total[key] += (per100[key] * grams) / 100;
    }
  }
  const tenth = (value: number): number => Math.round((value / recipe.servings) * 10) / 10;
  return {
    perServing: {
      kcal: Math.round(total.kcal / recipe.servings),
      proteinG: tenth(total.proteinG),
      fatG: tenth(total.fatG),
      carbsG: tenth(total.carbsG),
    },
    unknown: [...unknown].sort(),
  };
}
