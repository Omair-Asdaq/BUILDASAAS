import { formatAmount } from './amounts.js';
import type { Allergen } from './ingredients.js';
import type { Recipe, RecipeLine } from './recipes.js';
import type { ShoppingItem, ShoppingList } from './shopping.js';
import { dimensionOf } from './units.js';
import type { Unit } from './units.js';

function quantity(amount: number | null, unit: Unit, ingredient: string): string {
  if (amount === null || dimensionOf(unit) === 'unmeasured') {
    return unit === 'pinch' ? `a pinch of ${ingredient}` : `${ingredient}, to taste`;
  }
  if (unit === 'piece') {
    return `${formatAmount(amount)} ${ingredient}`;
  }
  return `${formatAmount(amount)} ${unit} ${ingredient}`;
}

const line = (entry: RecipeLine): string =>
  `- ${quantity(entry.amount, entry.unit, entry.ingredient)}${entry.note === '' ? '' : `, ${entry.note}`}`;

const contains = (allergens: readonly Allergen[]): string =>
  allergens.length === 0 ? 'Contains no listed allergens.' : `Contains: ${allergens.join(', ')}.`;

/** A recipe as text: its title, servings, ingredients, allergens and steps (README, rule 1). */
export function renderRecipe(recipe: Recipe, allergens: readonly Allergen[]): string {
  return [
    `# ${recipe.title}`,
    `Serves ${String(recipe.servings)}.`,
    '',
    ...recipe.lines.map(line),
    '',
    contains(allergens),
    '',
    ...recipe.steps.map((step, index) => `${String(index + 1)}. ${step}`),
  ].join('\n');
}

/** A shopping list as text, with its allergens (README, rule 1). */
export function renderShoppingList(list: ShoppingList): string {
  return [
    'Shopping list',
    ...list.items.map((item: ShoppingItem) => `- ${quantity(item.amount, item.unit, item.ingredient)}`),
    '',
    contains(list.allergens),
  ].join('\n');
}
