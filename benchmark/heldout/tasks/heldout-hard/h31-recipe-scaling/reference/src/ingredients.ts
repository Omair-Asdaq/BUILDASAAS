import { KitchenError } from './errors.js';

export const ALLERGENS = [
  'celery',
  'egg',
  'fish',
  'gluten',
  'lupin',
  'milk',
  'molluscs',
  'mustard',
  'nuts',
  'peanuts',
  'sesame',
  'shellfish',
  'soy',
  'sulphites',
] as const;

export type Allergen = (typeof ALLERGENS)[number];

export interface Ingredient {
  /** Lower case, as recipes name it. */
  name: string;
  /** Grams per millilitre, to turn a volume into a weight; `null` when it is not known. */
  densityGPerMl: number | null;
  allergens: Allergen[];
}

const NAME = /^[a-z][a-z -]{1,39}$/;

const copy = (ingredient: Ingredient): Ingredient => ({ ...ingredient, allergens: [...ingredient.allergens] });

/** The weight of a volume of an ingredient, through its density; `null` when the density is not known. */
export function gramsOf(ingredient: Ingredient, millilitres: number): number | null {
  return ingredient.densityGPerMl === null ? null : millilitres * ingredient.densityGPerMl;
}

/** What the kitchen knows about each ingredient. */
export class IngredientCatalog {
  private readonly ingredients = new Map<string, Ingredient>();

  add(ingredient: Ingredient): Ingredient {
    if (!NAME.test(ingredient.name)) {
      throw new KitchenError('invalid_input', `not an ingredient name: ${ingredient.name}`);
    }
    const density = ingredient.densityGPerMl;
    if (density !== null && !(Number.isFinite(density) && density > 0)) {
      throw new KitchenError('invalid_input', `${ingredient.name}: a density is a positive number of g/ml, or null`);
    }
    const unknown = ingredient.allergens.filter((allergen) => !(ALLERGENS as readonly string[]).includes(allergen));
    if (unknown.length > 0) {
      throw new KitchenError('invalid_input', `${ingredient.name}: not allergens: ${unknown.join(', ')}`);
    }
    if (this.ingredients.has(ingredient.name)) {
      throw new KitchenError('duplicate', `${ingredient.name} is already in the catalog`);
    }
    const stored: Ingredient = { ...ingredient, allergens: [...new Set(ingredient.allergens)].sort() };
    this.ingredients.set(stored.name, stored);
    return copy(stored);
  }

  get(name: string): Ingredient {
    const ingredient = this.ingredients.get(name);
    if (ingredient === undefined) {
      throw new KitchenError('not_found', `no ingredient ${name}`);
    }
    return copy(ingredient);
  }

  has(name: string): boolean {
    return this.ingredients.has(name);
  }

  /** Every ingredient, by name. */
  list(): Ingredient[] {
    return [...this.ingredients.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map(copy);
  }
}
