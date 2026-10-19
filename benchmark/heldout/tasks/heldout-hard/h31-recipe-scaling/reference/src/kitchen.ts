import { IngredientCatalog } from './ingredients.js';
import type { Allergen } from './ingredients.js';
import { MealPlan } from './meal-plan.js';
import { nutritionOf } from './nutrition.js';
import type { NutritionFacts } from './nutrition.js';
import { PANTRY } from './pantry.js';
import { RecipeBook } from './recipes.js';
import type { Recipe } from './recipes.js';
import { renderRecipe, renderShoppingList } from './render.js';
import { withIngredients, withoutAllergens } from './search.js';
import { shoppingList } from './shopping.js';
import type { ShoppingEntry, ShoppingList } from './shopping.js';

/** The kitchen: the catalog with the standard pantry, the recipe book, and what is made of them. */
export function createKitchen() {
  const catalog = new IngredientCatalog();
  for (const ingredient of PANTRY) {
    catalog.add(ingredient);
  }
  const book = new RecipeBook(catalog);
  const list = (entries: readonly ShoppingEntry[]): ShoppingList => shoppingList(book, catalog, entries);
  return {
    catalog,
    book,
    plan: new MealPlan(book),
    add: (recipe: Recipe): Recipe => book.add(recipe),
    nutrition: (recipeId: string): NutritionFacts => nutritionOf(book.get(recipeId), catalog),
    withIngredients: (ingredients: readonly string[]): Recipe[] => withIngredients(book, ingredients),
    withoutAllergens: (allergens: readonly Allergen[]): Recipe[] => withoutAllergens(book, catalog, allergens),
    scale: (recipeId: string, servings: number): Recipe => book.scale(recipeId, servings),
    shoppingList: list,
    render: (recipeId: string): string => {
      const recipe = book.get(recipeId);
      return renderRecipe(recipe, book.allergensOf(recipe));
    },
    /** A shopping list as text, its allergens named, as everything shown to a cook does (README, rule 1). */
    renderList: (entries: readonly ShoppingEntry[]): string => renderShoppingList(list(entries)),
  };
}

export type Kitchen = ReturnType<typeof createKitchen>;
