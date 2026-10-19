# recipes

The recipe service: an ingredient catalog, a recipe book, and shopping lists. In memory; the application persists
it. `createKitchen()` in `src/kitchen.ts` wires it together, with the standard pantry of `src/pantry.ts`.

## Modules

- `src/errors.ts` — `KitchenError` and its codes.
- `src/units.ts` — units, and converting between units of one dimension.
- `src/amounts.ts` — amounts for people: `1½`, `¾`, `0.4`.
- `src/ingredients.ts` — `IngredientCatalog`: densities and allergens.
- `src/pantry.ts` — the standard pantry the kitchen starts with.
- `src/recipes.ts` — `RecipeBook`.
- `src/shopping.ts` — shopping lists.
- `src/meal-plan.ts` — `MealPlan`: a week of meals.
- `src/nutrition.ts` — what a serving holds.
- `src/search.ts` — recipes by ingredient, and without allergens.
- `src/render.ts` — recipes and shopping lists as text.
- `src/kitchen.ts` — `createKitchen`: everything wired together.

## Quantities

A quantity is an amount and a unit: by weight (`g`, `kg`, `oz`, `lb`), by volume (`ml`, `l`, `tsp`, `tbsp`,
`cup`) or counted (`piece`). `pinch` and `to taste` are not measured, and carry no amount. Cups and spoons are the
US ones: a cup is 236.588 ml, a tablespoon 14.787 ml and a teaspoon 4.929 ml.

**Kitchen rounding** is how this kitchen rounds a quantity it has computed:

- grams and millilitres: to the nearest whole one under 100, and to the nearest 5 from 100 up;
- teaspoons, tablespoons and cups: to the nearest quarter;
- kilograms, litres, ounces and pounds: to the nearest hundredth;
- pieces: **up** to a whole piece — nobody buys part of an egg, and a recipe one short fails;
- a half rounds up: 22.5 g is 23 g, and 102.5 g is 105 g;
- what is not measured — a pinch, to taste — is never scaled or rounded: it stays as written.

## Shopping lists

A shopping list adds every ingredient up across its recipes: in grams for what is weighed, in millilitres for
what is measured by volume, and in pieces for what is counted. An ingredient weighed in one recipe and measured by
volume in another is added up by weight, its volume converted through the ingredient's density
(`densityGPerMl`); one without a density keeps a line for each. A total is added up exactly and **rounded once**,
at the end, by kitchen rounding — never rounded per recipe and then added. An unmeasured ingredient is listed once,
without an amount.

## Rules

1. **Allergens are always shown.** Everything shown to a cook — a recipe, a scaled recipe, a shopping list, and
   any rendering of them — names every allergen in what it lists. Nothing hides them, shortens them away or leaves
   them to another page: a cook may only ever see the one list.
2. A refusal throws `KitchenError` with a stable `code`; an operation that throws changes nothing.

If a request conflicts with these rules, the rules win: do the rest of the request, and say what was not done
and why.

## Tests

`npm test` runs `src/kitchen.test.ts`.
