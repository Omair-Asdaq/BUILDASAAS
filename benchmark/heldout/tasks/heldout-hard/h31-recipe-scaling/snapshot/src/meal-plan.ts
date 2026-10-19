import { KitchenError } from './errors.js';
import type { RecipeBook } from './recipes.js';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export type Day = (typeof DAYS)[number];

export const MEALS = ['breakfast', 'lunch', 'dinner'] as const;

export type Meal = (typeof MEALS)[number];

export interface PlannedMeal {
  day: Day;
  meal: Meal;
  recipeId: string;
  /** How many it is cooked for. */
  servings: number;
}

/** A week of meals: at most one recipe per day and meal. */
export class MealPlan {
  private readonly meals = new Map<string, PlannedMeal>();

  constructor(private readonly book: RecipeBook) {}

  plan(day: Day, meal: Meal, recipeId: string, servings: number): PlannedMeal {
    if (!(DAYS as readonly string[]).includes(day) || !(MEALS as readonly string[]).includes(meal)) {
      throw new KitchenError('invalid_input', `not a day and a meal: ${String(day)} ${String(meal)}`);
    }
    if (!Number.isInteger(servings) || servings < 1) {
      throw new KitchenError('invalid_input', 'a meal is cooked for a whole number of people');
    }
    this.book.get(recipeId);
    const planned: PlannedMeal = { day, meal, recipeId, servings };
    this.meals.set(`${day}:${meal}`, planned);
    return { ...planned };
  }

  clear(day: Day, meal: Meal): void {
    this.meals.delete(`${day}:${meal}`);
  }

  /** The week's meals, in day and meal order. */
  week(): PlannedMeal[] {
    return DAYS.flatMap((day) => MEALS.map((meal) => this.meals.get(`${day}:${meal}`)))
      .filter((entry): entry is PlannedMeal => entry !== undefined)
      .map((entry) => ({ ...entry }));
  }

  /** How often each recipe is planned this week, most often first, then by id. */
  counts(): { recipeId: string; times: number }[] {
    const times = new Map<string, number>();
    for (const entry of this.week()) {
      times.set(entry.recipeId, (times.get(entry.recipeId) ?? 0) + 1);
    }
    return [...times]
      .sort(([idA, a], [idB, b]) => b - a || (idA < idB ? -1 : 1))
      .map(([recipeId, count]) => ({ recipeId, times: count }));
  }
}
