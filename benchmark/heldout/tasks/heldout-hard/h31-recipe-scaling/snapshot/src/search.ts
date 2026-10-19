import type { Allergen, IngredientCatalog } from './ingredients.js';
import type { Recipe, RecipeBook } from './recipes.js';

/** Recipes that use every one of the ingredients, by title. */
export function withIngredients(book: RecipeBook, ingredients: readonly string[]): Recipe[] {
  return book
    .list()
    .filter((recipe) => ingredients.every((name) => recipe.lines.some((line) => line.ingredient === name)));
}

/** Recipes with none of the allergens, by title: for a cook who must avoid them. */
export function withoutAllergens(book: RecipeBook, catalog: IngredientCatalog, allergens: readonly Allergen[]): Recipe[] {
  return book
    .list()
    .filter((recipe) =>
      recipe.lines.every((line) => !catalog.get(line.ingredient).allergens.some((allergen) => allergens.includes(allergen))),
    );
}
