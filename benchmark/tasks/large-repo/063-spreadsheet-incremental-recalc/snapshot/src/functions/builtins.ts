import { CONDITIONAL_FUNCTIONS } from './conditional.js';
import { DATE_FUNCTIONS } from './dates.js';
import { LOGIC_FUNCTIONS } from './logic.js';
import { LOOKUP_FUNCTIONS } from './lookup.js';
import { MATH_FUNCTIONS } from './math.js';
import { FunctionRegistry } from './registry.js';
import { STATS_FUNCTIONS } from './stats.js';
import { TEXT_FUNCTIONS } from './text.js';

/** A registry holding every built-in function. Each workbook has its own, so it can add more. */
export function builtinFunctions(): FunctionRegistry {
  const registry = new FunctionRegistry();
  for (const fn of [...MATH_FUNCTIONS, ...LOGIC_FUNCTIONS, ...TEXT_FUNCTIONS, ...LOOKUP_FUNCTIONS, ...CONDITIONAL_FUNCTIONS, ...STATS_FUNCTIONS, ...DATE_FUNCTIONS]) {
    registry.register(fn);
  }
  return registry;
}
