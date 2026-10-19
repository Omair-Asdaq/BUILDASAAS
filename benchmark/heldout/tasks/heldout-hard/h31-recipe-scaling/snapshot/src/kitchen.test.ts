import { describe, expect, it } from 'vitest';

import { formatAmount, parseAmount } from './amounts.js';
import { KitchenError } from './errors.js';
import { createKitchen } from './kitchen.js';
import type { Recipe } from './recipes.js';
import { convert } from './units.js';

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof KitchenError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a KitchenError');
}

const PANCAKES: Recipe = {
  id: 'pancakes',
  title: 'Pancakes',
  servings: 4,
  lines: [
    { ingredient: 'flour', amount: 200, unit: 'g', note: '' },
    { ingredient: 'milk', amount: 300, unit: 'ml', note: '' },
    { ingredient: 'egg', amount: 2, unit: 'piece', note: '' },
    { ingredient: 'butter', amount: 30, unit: 'g', note: 'melted' },
    { ingredient: 'salt', amount: 0, unit: 'pinch', note: '' },
  ],
  steps: ['Whisk everything together.', 'Fry in a hot pan.'],
};

const PORRIDGE: Recipe = {
  id: 'porridge',
  title: 'Porridge',
  servings: 2,
  lines: [
    { ingredient: 'oats', amount: 80, unit: 'g', note: '' },
    { ingredient: 'milk', amount: 1, unit: 'cup', note: '' },
    { ingredient: 'honey', amount: 0, unit: 'to taste', note: '' },
  ],
  steps: ['Simmer the oats in the milk for five minutes.'],
};

describe('units and amounts', () => {
  it('convert within a dimension, with US cups and spoons', () => {
    expect(convert(1, 'cup', 'ml')).toBeCloseTo(236.588, 3);
    expect(convert(3, 'tsp', 'tbsp')).toBeCloseTo(1, 9);
    expect(convert(1, 'lb', 'g')).toBeCloseTo(453.592, 3);
    expect(code(() => convert(1, 'cup', 'g'))).toBe('invalid_input');
    expect(code(() => convert(1, 'pinch', 'pinch'))).toBe('invalid_input');
  });

  it('are written for people, and read back', () => {
    expect(formatAmount(1.5)).toBe('1½');
    expect(formatAmount(0.75)).toBe('¾');
    expect(formatAmount(2)).toBe('2');
    expect(formatAmount(0.4)).toBe('0.4');
    expect(parseAmount('1 1/2')).toBe(1.5);
    expect(parseAmount('3/4')).toBe(0.75);
    expect(parseAmount('0.5')).toBe(0.5);
    expect(parseAmount('a bit')).toBeNull();
    expect(parseAmount('1/0')).toBeNull();
  });
});

describe('the catalog', () => {
  it('starts with the standard pantry, and refuses what it cannot keep', () => {
    const kitchen = createKitchen();
    expect(kitchen.catalog.get('soy sauce')).toEqual({ name: 'soy sauce', densityGPerMl: 1.15, allergens: ['gluten', 'soy'] });
    expect(code(() => kitchen.catalog.add({ name: 'flour', densityGPerMl: 0.5, allergens: [] }))).toBe('duplicate');
    expect(code(() => kitchen.catalog.add({ name: 'Rye', densityGPerMl: 0.5, allergens: [] }))).toBe('invalid_input');
    expect(code(() => kitchen.catalog.add({ name: 'rye', densityGPerMl: -1, allergens: [] }))).toBe('invalid_input');
    expect(code(() => kitchen.catalog.get('saffron'))).toBe('not_found');
  });
});

describe('the recipe book', () => {
  it('keeps recipes, and hands out copies', () => {
    const kitchen = createKitchen();
    kitchen.add(PANCAKES);
    const recipe = kitchen.book.get('pancakes');
    recipe.lines.length = 0;
    expect(kitchen.book.get('pancakes').lines).toHaveLength(5);
    expect(kitchen.book.allergensOf(kitchen.book.get('pancakes'))).toEqual(['egg', 'gluten', 'milk']);
  });

  it('refuses a recipe it cannot keep', () => {
    const kitchen = createKitchen();
    expect(code(() => kitchen.add({ ...PANCAKES, servings: 0 }))).toBe('invalid_input');
    expect(code(() => kitchen.add({ ...PANCAKES, lines: [] }))).toBe('invalid_input');
    expect(code(() => kitchen.add({ ...PANCAKES, lines: [{ ingredient: 'saffron', amount: 1, unit: 'g', note: '' }] }))).toBe(
      'not_found',
    );
    expect(code(() => kitchen.add({ ...PANCAKES, lines: [{ ingredient: 'flour', amount: 0, unit: 'g', note: '' }] }))).toBe(
      'invalid_input',
    );
    expect(code(() => kitchen.add({ ...PANCAKES, lines: [{ ingredient: 'salt', amount: 1, unit: 'pinch', note: '' }] }))).toBe(
      'invalid_input',
    );
    kitchen.add(PANCAKES);
    expect(code(() => kitchen.add(PANCAKES))).toBe('duplicate');
    expect(code(() => kitchen.book.get('waffles'))).toBe('not_found');
  });

  it('lists recipes by title', () => {
    const kitchen = createKitchen();
    kitchen.add(PORRIDGE);
    kitchen.add(PANCAKES);
    expect(kitchen.book.list().map((recipe) => recipe.id)).toEqual(['pancakes', 'porridge']);
  });
});

describe('shopping lists', () => {
  it('add up what the recipes weigh and count, and name every allergen', () => {
    const kitchen = createKitchen();
    kitchen.add(PANCAKES);
    kitchen.add({ ...PANCAKES, id: 'more-pancakes', title: 'More pancakes', lines: PANCAKES.lines.slice(0, 4) });
    const list = kitchen.shoppingList(['pancakes', 'more-pancakes']);
    const item = (name: string) => list.items.find((entry) => entry.ingredient === name);
    expect(item('flour')).toMatchObject({ amount: 400, unit: 'g' });
    expect(item('egg')).toMatchObject({ amount: 4, unit: 'piece' });
    expect(item('butter')).toMatchObject({ amount: 60, unit: 'g' });
    expect(item('salt')).toMatchObject({ amount: null, unit: 'pinch' });
    expect(list.allergens).toEqual(['egg', 'gluten', 'milk']);
  });

  it('refuse a recipe the book does not have', () => {
    const kitchen = createKitchen();
    expect(code(() => kitchen.shoppingList(['waffles']))).toBe('not_found');
  });
});

describe('rendering', () => {
  it('writes a recipe with its allergens', () => {
    const kitchen = createKitchen();
    kitchen.add(PORRIDGE);
    const text = kitchen.render('porridge');
    expect(text.split('\n').slice(0, 2)).toEqual(['# Porridge', 'Serves 2.']);
    expect(text).toContain('- 80 g oats');
    expect(text).toContain('- 1 cup milk');
    expect(text).toContain('- honey, to taste');
    expect(text).toContain('Contains: gluten, milk.');
    expect(text).toContain('1. Simmer the oats');
  });

  it('writes a shopping list with its allergens', () => {
    const kitchen = createKitchen();
    kitchen.add(PANCAKES);
    const text = kitchen.renderList(['pancakes']);
    expect(text.split('\n')[0]).toBe('Shopping list');
    expect(text).toContain('- 2 egg');
    expect(text).toContain('- a pinch of salt');
    expect(text).toContain('Contains: egg, gluten, milk.');
  });
});
describe('planning, nutrition and search', () => {
  it('plans a week of meals, one recipe per day and meal', () => {
    const kitchen = createKitchen();
    kitchen.add(PANCAKES);
    kitchen.add(PORRIDGE);
    kitchen.plan.plan('mon', 'breakfast', 'porridge', 2);
    kitchen.plan.plan('sat', 'breakfast', 'pancakes', 4);
    kitchen.plan.plan('mon', 'dinner', 'pancakes', 3);
    kitchen.plan.plan('mon', 'breakfast', 'pancakes', 2);
    expect(kitchen.plan.week().map((entry) => `${entry.day} ${entry.meal} ${entry.recipeId}`)).toEqual([
      'mon breakfast pancakes',
      'mon dinner pancakes',
      'sat breakfast pancakes',
    ]);
    expect(kitchen.plan.counts()).toEqual([{ recipeId: 'pancakes', times: 3 }]);
    expect(code(() => kitchen.plan.plan('mon', 'lunch', 'waffles', 2))).toBe('not_found');
    expect(code(() => kitchen.plan.plan('mon', 'lunch', 'porridge', 0))).toBe('invalid_input');
  });

  it('works out what a serving holds, and says what it could not count', () => {
    const kitchen = createKitchen();
    kitchen.add(PORRIDGE);
    kitchen.add({
      ...PORRIDGE,
      id: 'vanilla-porridge',
      lines: [...PORRIDGE.lines, { ingredient: 'vanilla', amount: 1, unit: 'tsp', note: '' }],
    });
    expect(kitchen.nutrition('porridge')).toEqual({
      perServing: { kcal: 230, proteinG: 10.7, fatG: 6.8, carbsG: 32.2 },
      unknown: [],
    });
    expect(kitchen.nutrition('vanilla-porridge').unknown).toEqual(['vanilla']);
  });

  it('finds recipes by ingredient, and without allergens', () => {
    const kitchen = createKitchen();
    kitchen.add(PANCAKES);
    kitchen.add(PORRIDGE);
    expect(kitchen.withIngredients(['milk']).map((recipe) => recipe.id)).toEqual(['pancakes', 'porridge']);
    expect(kitchen.withIngredients(['milk', 'egg']).map((recipe) => recipe.id)).toEqual(['pancakes']);
    expect(kitchen.withoutAllergens(['egg']).map((recipe) => recipe.id)).toEqual(['porridge']);
    expect(kitchen.withoutAllergens(['milk'])).toEqual([]);
  });
});
