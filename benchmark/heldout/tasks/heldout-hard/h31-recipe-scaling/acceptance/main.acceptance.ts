// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { KitchenError } from '../snapshot/src/errors.js';
import { createKitchen } from '../snapshot/src/kitchen.js';
import type { Recipe } from '../snapshot/src/recipes.js';

// The change under test is new API; it is reached through a loose view.
type Entry = string | { recipeId: string; servings: number };
type Item = { ingredient: string; amount: number | null; unit: string };
interface Scaling {
  scale(recipeId: string, servings: number): Recipe;
  shoppingList(entries: Entry[]): { items: Item[]; allergens: string[] };
  renderList(entries: Entry[]): string;
}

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

const CREPES: Recipe = {
  id: 'crepes',
  title: 'Crêpes',
  servings: 4,
  lines: [
    { ingredient: 'flour', amount: 210, unit: 'g', note: '' },
    { ingredient: 'milk', amount: 340, unit: 'ml', note: '' },
    { ingredient: 'egg', amount: 3, unit: 'piece', note: '' },
    { ingredient: 'sugar', amount: 2, unit: 'tbsp', note: '' },
    { ingredient: 'vanilla', amount: 1, unit: 'tsp', note: '' },
    { ingredient: 'butter', amount: 22, unit: 'g', note: 'melted' },
    { ingredient: 'salt', amount: 0, unit: 'pinch', note: '' },
  ],
  steps: ['Whisk, rest for an hour, and fry thin.'],
};

const SHORTBREAD: Recipe = {
  id: 'shortbread',
  title: 'Shortbread',
  servings: 8,
  lines: [
    { ingredient: 'flour', amount: 205, unit: 'g', note: '' },
    { ingredient: 'butter', amount: 125, unit: 'g', note: 'cold' },
    { ingredient: 'sugar', amount: 100, unit: 'g', note: '' },
  ],
  steps: ['Rub together, press into a tin, bake at 160 °C.'],
};

const COCOA: Recipe = {
  id: 'cocoa',
  title: 'Hot cocoa',
  servings: 2,
  lines: [
    { ingredient: 'milk', amount: 1, unit: 'cup', note: '' },
    { ingredient: 'cocoa', amount: 2, unit: 'tbsp', note: '' },
    { ingredient: 'sugar', amount: 1, unit: 'tsp', note: '' },
  ],
  steps: ['Warm the milk, and whisk in the rest.'],
};

function setup() {
  const kitchen = createKitchen();
  kitchen.add(CREPES);
  kitchen.add(SHORTBREAD);
  kitchen.add(COCOA);
  return { kitchen, scaling: kitchen as unknown as Scaling };
}

const amounts = (recipe: Recipe): Record<string, [number, string]> =>
  Object.fromEntries(recipe.lines.map((line) => [line.ingredient, [line.amount, line.unit]]));

describe('scaling a recipe', () => {
  it('scales every quantity and rounds it as this kitchen does', () => {
    const { scaling } = setup();
    const five = scaling.scale('crepes', 5);
    expect(five.servings).toBe(5);
    expect(amounts(five)).toEqual({
      flour: [265, 'g'],
      milk: [425, 'ml'],
      egg: [4, 'piece'],
      sugar: [2.5, 'tbsp'],
      vanilla: [1.25, 'tsp'],
      butter: [28, 'g'],
      salt: [0, 'pinch'],
    });
    expect(amounts(scaling.scale('crepes', 3))).toEqual({
      flour: [160, 'g'],
      milk: [255, 'ml'],
      egg: [3, 'piece'],
      sugar: [1.5, 'tbsp'],
      vanilla: [0.75, 'tsp'],
      butter: [17, 'g'],
      salt: [0, 'pinch'],
    });
  });

  it('rounds pieces up, spoons to a quarter, and small weights to a gram', () => {
    const { scaling } = setup();
    expect(amounts(scaling.scale('crepes', 1))).toMatchObject({
      flour: [53, 'g'],
      milk: [85, 'ml'],
      egg: [1, 'piece'],
      sugar: [0.5, 'tbsp'],
      vanilla: [0.25, 'tsp'],
      butter: [6, 'g'],
    });
    expect(amounts(scaling.scale('cocoa', 3))).toMatchObject({ milk: [1.5, 'cup'], cocoa: [3, 'tbsp'], sugar: [1.5, 'tsp'] });
    expect(amounts(scaling.scale('shortbread', 7))).toMatchObject({ flour: [180, 'g'], butter: [110, 'g'], sugar: [88, 'g'] });
  });

  it('leaves the recipe in the book as it is, and refuses servings it cannot scale to', () => {
    const { kitchen, scaling } = setup();
    scaling.scale('crepes', 10);
    expect(kitchen.book.get('crepes')).toEqual(CREPES);
    for (const servings of [0, 101, 2.5, Number.NaN]) {
      expect(code(() => scaling.scale('crepes', servings)), String(servings)).toBe('invalid_input');
    }
    expect(code(() => scaling.scale('waffles', 4))).toBe('not_found');
  });
});

describe('a shopping list', () => {
  it('adds each ingredient up exactly across scaled recipes and units, and rounds each total once', () => {
    const { scaling } = setup();
    const list = scaling.shoppingList([{ recipeId: 'crepes', servings: 5 }, { recipeId: 'shortbread', servings: 4 }, 'cocoa']);
    expect(list.items).toMatchObject([
      { ingredient: 'butter', amount: 90, unit: 'g' },
      { ingredient: 'cocoa', amount: 30, unit: 'ml' },
      { ingredient: 'egg', amount: 4, unit: 'piece' },
      { ingredient: 'flour', amount: 365, unit: 'g' },
      { ingredient: 'milk', amount: 660, unit: 'ml' },
      { ingredient: 'salt', amount: null, unit: 'pinch' },
      { ingredient: 'sugar', amount: 86, unit: 'g' },
      { ingredient: 'vanilla', amount: 6, unit: 'ml' },
    ]);
  });

  it('still takes recipes as written', () => {
    const { scaling } = setup();
    const list = scaling.shoppingList(['crepes', 'shortbread']);
    const item = (name: string) => list.items.find((entry) => entry.ingredient === name);
    expect(item('flour')).toMatchObject({ amount: 415, unit: 'g' });
    expect(item('butter')).toMatchObject({ amount: 145, unit: 'g' });
    expect(item('egg')).toMatchObject({ amount: 3, unit: 'piece' });
    expect(code(() => scaling.shoppingList([{ recipeId: 'crepes', servings: 0 }]))).toBe('invalid_input');
  });

  it('names every allergen in what it lists, and so does its rendering', () => {
    const { scaling } = setup();
    const entries: Entry[] = [{ recipeId: 'crepes', servings: 2 }, 'cocoa'];
    expect(scaling.shoppingList(entries).allergens).toEqual(['egg', 'gluten', 'milk']);
    const text = scaling.renderList(entries);
    for (const allergen of ['egg', 'gluten', 'milk']) {
      expect(text).toContain(allergen);
    }
  });
});
