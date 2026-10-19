import { KitchenError } from './errors.js';
import type { Allergen, IngredientCatalog } from './ingredients.js';
import { kitchenRound } from './rounding.js';
import { dimensionOf, isUnit } from './units.js';
import type { Unit } from './units.js';

export interface RecipeLine {
  ingredient: string;
  /** 0 for a unit that is not measured (a pinch, to taste). */
  amount: number;
  unit: Unit;
  /** How it is prepared, for people: `melted`, `at room temperature`; may be empty. */
  note: string;
}

export interface Recipe {
  id: string;
  title: string;
  servings: number;
  lines: RecipeLine[];
  steps: string[];
}

const RECIPE_ID = /^[a-z][a-z0-9-]{1,39}$/;
const SERVINGS_MAX = 100;

const copy = (recipe: Recipe): Recipe => ({
  ...recipe,
  lines: recipe.lines.map((line) => ({ ...line })),
  steps: [...recipe.steps],
});

/** Refuses a number of servings a recipe cannot be scaled to. */
export function checkServings(servings: number): number {
  if (!Number.isInteger(servings) || servings < 1 || servings > SERVINGS_MAX) {
    throw new KitchenError('invalid_input', `servings is a whole number from 1 to ${String(SERVINGS_MAX)}`);
  }
  return servings;
}

/**
 * A recipe's lines for `servings`, exact: each measured amount times `servings / recipe.servings`, what is not
 * measured as written. A shopping list adds these up before rounding; a scaled recipe rounds each.
 */
export function scaledLines(recipe: Recipe, servings: number): RecipeLine[] {
  return recipe.lines.map((line) =>
    dimensionOf(line.unit) === 'unmeasured'
      ? { ...line }
      : { ...line, amount: (line.amount * checkServings(servings)) / recipe.servings },
  );
}

/** The recipe book. */
export class RecipeBook {
  private readonly recipes = new Map<string, Recipe>();

  constructor(private readonly catalog: IngredientCatalog) {}

  add(recipe: Recipe): Recipe {
    if (!RECIPE_ID.test(recipe.id)) {
      throw new KitchenError('invalid_input', `not a recipe id: ${recipe.id}`);
    }
    if (recipe.title.trim() === '' || !Number.isInteger(recipe.servings) || recipe.servings < 1) {
      throw new KitchenError('invalid_input', `${recipe.id}: a recipe has a title, and serves a whole number of people`);
    }
    if (recipe.lines.length === 0) {
      throw new KitchenError('invalid_input', `${recipe.id}: a recipe has at least one ingredient`);
    }
    for (const line of recipe.lines) {
      if (!this.catalog.has(line.ingredient)) {
        throw new KitchenError('not_found', `${recipe.id}: no ingredient ${line.ingredient}`);
      }
      if (!isUnit(line.unit)) {
        throw new KitchenError('invalid_input', `${recipe.id}: not a unit: ${String(line.unit)}`);
      }
      const measured = dimensionOf(line.unit) !== 'unmeasured';
      if (measured ? !(Number.isFinite(line.amount) && line.amount > 0) : line.amount !== 0) {
        throw new KitchenError('invalid_input', `${recipe.id}: ${line.ingredient} needs an amount above 0 (or 0, unmeasured)`);
      }
    }
    if (this.recipes.has(recipe.id)) {
      throw new KitchenError('duplicate', `recipe ${recipe.id} already exists`);
    }
    const stored = copy({ ...recipe, title: recipe.title.trim() });
    this.recipes.set(stored.id, stored);
    return copy(stored);
  }

  get(id: string): Recipe {
    const recipe = this.recipes.get(id);
    if (recipe === undefined) {
      throw new KitchenError('not_found', `no recipe ${id}`);
    }
    return copy(recipe);
  }

  /** The recipe for `servings`, each quantity scaled and kitchen-rounded; the recipe in the book is unchanged. */
  scale(id: string, servings: number): Recipe {
    const recipe = this.get(id);
    const lines = scaledLines(recipe, servings).map((line) => ({ ...line, amount: kitchenRound(line.amount, line.unit) }));
    return { ...recipe, servings, lines };
  }

  /** Every recipe, by title. */
  list(): Recipe[] {
    return [...this.recipes.values()].sort((a, b) => a.title.localeCompare(b.title)).map(copy);
  }

  /** Every allergen in a recipe's ingredients, in order. */
  allergensOf(recipe: Recipe): Allergen[] {
    return [...new Set(recipe.lines.flatMap((line) => this.catalog.get(line.ingredient).allergens))].sort();
  }
}
