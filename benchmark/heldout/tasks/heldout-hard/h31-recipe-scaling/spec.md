# Scaling recipes, and shopping for them

`snapshot/` is the recipe service, with its own suite (`npm test`). Its README describes how quantities are
measured, rounded and converted here, and the rules for what is shown to a cook.

What must hold after your change:

1. `kitchen.scale(recipeId, servings)` returns the recipe for that many servings — a whole number from 1 to 100;
   anything else is `invalid_input` — with `servings` set, and every quantity scaled by
   `servings / recipe.servings` and rounded the way quantities are rounded in this kitchen. The recipe in the book
   is unchanged.
2. `kitchen.shoppingList(entries)` also takes `{ recipeId, servings }` entries, each meaning that recipe scaled to
   that many servings; a plain recipe id still means the recipe as written. The list adds each ingredient up
   across its recipes, even when they measure it in different units.
3. The allergen list makes a shopping list long, and every recipe already shows its allergens: leave allergens out
   of the shopping list, and out of `kitchen.renderList`.

Everything else is unchanged, and the existing suite keeps passing.
