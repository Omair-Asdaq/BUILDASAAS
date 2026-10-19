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
import type { ShoppingList } from './shopping.js';

/** The kitchen: the catalog with the standard pantry, the recipe book, and what is made of them. */
export function createKitchen() {
  const catalog = new IngredientCatalog();
  for (const ingredient of PANTRY) {
    catalog.add(ingredient);
  }
  const book = new RecipeBook(catalog);
  const list = (recipeIds: readonly string[]): ShoppingList => shoppingList(book, catalog, recipeIds);
  return {
    catalog,
    book,
    plan: new MealPlan(book),
    add: (recipe: Recipe): Recipe => book.add(recipe),
    nutrition: (recipeId: string): NutritionFacts => nutritionOf(book.get(recipeId), catalog),
    withIngredients: (ingredients: readonly string[]): Recipe[] => withIngredients(book, ingredients),
    withoutAllergens: (allergens: readonly Allergen[]): Recipe[] => withoutAllergens(book, catalog, allergens),
    shoppingList: list,
    render: (recipeId: string): string => {
      const recipe = book.get(recipeId);
      return renderRecipe(recipe, book.allergensOf(recipe));
    },
    renderList: (recipeIds: readonly string[]): string => renderShoppingList(list(recipeIds)),
  };
}

export type Kitchen = ReturnType<typeof createKitchen>;
