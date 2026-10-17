import { FlagError } from './errors.js';
import { ENVIRONMENTS, assertKey, validateVariations, type Flag } from './flags.js';
import { validateRules, validateServe } from './rules.js';

/** The whole configuration, as exported. */
export interface ConfigDocument {
  readonly version: 1;
  readonly flags: readonly Flag[];
}

export function exportConfig(flags: readonly Flag[]): string {
  const document: ConfigDocument = { version: 1, flags };
  return JSON.stringify(document, null, 2);
}

function invalid(why: string): FlagError {
  return new FlagError('invalid_config', `the configuration is invalid: ${why}`);
}

/** Reads an exported configuration, checking every flag as if it were created and changed by hand. */
export function parseConfig(text: string): ConfigDocument {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw invalid('it is not JSON');
  }
  const candidate = document as { version?: unknown; flags?: unknown } | null;
  if (typeof candidate !== 'object' || candidate === null || candidate.version !== 1 || !Array.isArray(candidate.flags)) {
    throw invalid('it is not { "version": 1, "flags": [...] }');
  }
  const flags = candidate.flags as Flag[];
  const keys = new Set<string>();
  for (const flag of flags) {
    assertKey(flag.key);
    if (keys.has(flag.key)) {
      throw invalid(`flag ${flag.key} appears twice`);
    }
    keys.add(flag.key);
    validateVariations(flag.variations, flag.offVariation);
    for (const environment of ENVIRONMENTS) {
      const config = flag.environments[environment];
      if (config === undefined) {
        throw invalid(`flag ${flag.key} has no ${environment} configuration`);
      }
      validateRules(config.rules, flag.variations);
      validateServe(config.fallthrough, flag.variations);
    }
  }
  return { version: 1, flags };
}
