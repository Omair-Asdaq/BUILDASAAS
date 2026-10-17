import { CONDITIONAL_FUNCTIONS } from './conditional.js';
import { DATE_FUNCTIONS } from './dates.js';
import { MATH_FUNCTIONS } from './math.js';
import { FunctionRegistry } from './registry.js';
import { TEXT_FUNCTIONS } from './text.js';

/** A registry holding every scalar function the engine ships with. */
export function builtinFunctions(): FunctionRegistry {
  const registry = new FunctionRegistry();
  registry.registerAll(TEXT_FUNCTIONS);
  registry.registerAll(MATH_FUNCTIONS);
  registry.registerAll(CONDITIONAL_FUNCTIONS);
  registry.registerAll(DATE_FUNCTIONS);
  return registry;
}
