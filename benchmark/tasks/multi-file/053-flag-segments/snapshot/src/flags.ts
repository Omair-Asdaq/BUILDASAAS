import { FlagError } from './errors.js';
import type { Serve, TargetingRule } from './rules.js';

export const ENVIRONMENTS = ['development', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export interface EnvironmentConfig {
  readonly enabled: boolean;
  /** Variation to the user keys that get it outright. */
  readonly targets: Readonly<Record<string, readonly string[]>>;
  readonly rules: readonly TargetingRule[];
  /** What a context no rule matched gets. */
  readonly fallthrough: Serve;
}

export interface Flag {
  readonly key: string;
  readonly description: string;
  readonly variations: readonly string[];
  /** Served wherever the flag is off. */
  readonly offVariation: string;
  readonly environments: Readonly<Record<Environment, EnvironmentConfig>>;
  /** 1 when created, and one more with every change. */
  readonly version: number;
}

export const KEY_PATTERN = /^[a-z][a-z0-9-]{1,48}$/;

export function assertKey(key: string): void {
  if (!KEY_PATTERN.test(key)) {
    throw new FlagError('invalid_key', `'${key}' is not a key like checkout-v2`);
  }
}

export function assertEnvironment(environment: string): asserts environment is Environment {
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    throw new FlagError('unknown_environment', `there is no environment '${environment}'`);
  }
}

export function validateVariations(variations: readonly string[], offVariation: string): void {
  if (variations.length < 2 || new Set(variations).size !== variations.length || variations.includes('')) {
    throw new FlagError('invalid_variations', 'a flag has two or more distinct, non-empty variations');
  }
  if (!variations.includes(offVariation)) {
    throw new FlagError('invalid_variations', `the off variation '${offVariation}' is not one of the variations`);
  }
}

/** A new flag: off everywhere, falling through to its first variation. */
export function newFlag(key: string, description: string, variations: readonly string[], offVariation: string): Flag {
  const config: EnvironmentConfig = { enabled: false, targets: {}, rules: [], fallthrough: { variation: variations[0] } };
  return {
    key,
    description,
    variations: [...variations],
    offVariation,
    environments: { development: config, staging: config, production: config },
    version: 1,
  };
}

const byKey = (a: { key: string }, b: { key: string }): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export class FlagStore {
  private readonly flags = new Map<string, Flag>();

  add(flag: Flag): Flag {
    if (this.flags.has(flag.key)) {
      throw new FlagError('duplicate_flag', `there is already a flag '${flag.key}'`);
    }
    this.flags.set(flag.key, flag);
    return flag;
  }

  get(key: string): Flag {
    const flag = this.flags.get(key);
    if (flag === undefined) {
      throw new FlagError('unknown_flag', `there is no flag '${key}'`);
    }
    return flag;
  }

  /** Replaces one environment's configuration and bumps the version. */
  updateEnvironment(key: string, environment: Environment, config: EnvironmentConfig): Flag {
    const flag = this.get(key);
    const next: Flag = {
      ...flag,
      environments: { ...flag.environments, [environment]: config },
      version: flag.version + 1,
    };
    this.flags.set(key, next);
    return next;
  }

  /** Every flag, by key. */
  list(): Flag[] {
    return [...this.flags.values()].sort(byKey);
  }

  replaceAll(flags: readonly Flag[]): void {
    this.flags.clear();
    for (const flag of flags) {
      this.flags.set(flag.key, flag);
    }
  }
}
