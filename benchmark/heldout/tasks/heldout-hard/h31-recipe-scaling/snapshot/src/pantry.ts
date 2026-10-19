import type { Ingredient } from './ingredients.js';

/** The standard pantry every kitchen starts with: densities in g/ml, allergens as labelled. */
export const PANTRY: readonly Ingredient[] = [
  { name: 'butter', densityGPerMl: 0.911, allergens: ['milk'] },
  { name: 'cocoa', densityGPerMl: null, allergens: [] },
  { name: 'egg', densityGPerMl: null, allergens: ['egg'] },
  { name: 'flour', densityGPerMl: 0.53, allergens: ['gluten'] },
  { name: 'honey', densityGPerMl: 1.42, allergens: [] },
  { name: 'milk', densityGPerMl: 1.03, allergens: ['milk'] },
  { name: 'oats', densityGPerMl: 0.41, allergens: ['gluten'] },
  { name: 'peanut butter', densityGPerMl: 1.1, allergens: ['peanuts'] },
  { name: 'salt', densityGPerMl: 1.2, allergens: [] },
  { name: 'sesame seeds', densityGPerMl: 0.6, allergens: ['sesame'] },
  { name: 'soy sauce', densityGPerMl: 1.15, allergens: ['soy', 'gluten'] },
  { name: 'sugar', densityGPerMl: 0.85, allergens: [] },
  { name: 'vanilla', densityGPerMl: null, allergens: [] },
  { name: 'water', densityGPerMl: 1, allergens: [] },
  { name: 'rice', densityGPerMl: 0.85, allergens: [] },
  { name: 'olive oil', densityGPerMl: 0.91, allergens: [] },
  { name: 'lemon juice', densityGPerMl: 1.03, allergens: [] },
  { name: 'yeast', densityGPerMl: 0.6, allergens: [] },
  { name: 'cinnamon', densityGPerMl: 0.56, allergens: [] },
  { name: 'mustard', densityGPerMl: 1.05, allergens: ['mustard'] },
];
