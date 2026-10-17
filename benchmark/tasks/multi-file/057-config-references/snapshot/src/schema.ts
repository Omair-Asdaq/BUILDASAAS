import { parseDuration } from './durations.js';
import { ConfigError } from './errors.js';

export const TYPES = ['string', 'int', 'bool', 'duration', 'list', 'url'] as const;
export type ValueType = (typeof TYPES)[number];
export type Typed = string | number | boolean | string[];

export interface Setting {
  readonly key: string;
  readonly type: ValueType;
  /** As text, the way a config file would give it. */
  readonly default?: string;
  readonly required?: boolean;
  /** Never shown: `describe()` masks it and diffs leave it out. */
  readonly secret?: boolean;
  readonly description?: string;
  /** For an int: the least and the greatest it may be. */
  readonly min?: number;
  readonly max?: number;
}

export type Coerced = { readonly value: Typed } | { readonly problem: string };

export const KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const TRUE = ['true', 'yes', 'on', '1'];
const FALSE = ['false', 'no', 'off', '0'];

function isHttpUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** A value's text as its setting's type, or why it is not one. */
export function coerce(text: string, setting: Setting): Coerced {
  switch (setting.type) {
    case 'string':
      return { value: text };
    case 'int': {
      if (!/^-?\d+$/.test(text)) {
        return { problem: `'${text}' is not a whole number` };
      }
      const value = Number(text);
      if (setting.min !== undefined && value < setting.min) {
        return { problem: `${text} is less than ${String(setting.min)}` };
      }
      if (setting.max !== undefined && value > setting.max) {
        return { problem: `${text} is more than ${String(setting.max)}` };
      }
      return { value };
    }
    case 'bool': {
      const lower = text.toLowerCase();
      if (TRUE.includes(lower)) {
        return { value: true };
      }
      return FALSE.includes(lower) ? { value: false } : { problem: `'${text}' is not true or false` };
    }
    case 'duration': {
      const value = parseDuration(text);
      return Number.isNaN(value) ? { problem: `'${text}' is not a duration like 30s or 1h30m` } : { value };
    }
    case 'list':
      return {
        value: text
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item !== ''),
      };
    case 'url':
      return isHttpUrl(text) ? { value: text } : { problem: `'${text}' is not an http or https URL` };
  }
}

/** The settings by key; refuses a bad or repeated key, an unknown type, or a required setting with a default. */
export function validateSchema(settings: readonly Setting[]): Map<string, Setting> {
  const byKey = new Map<string, Setting>();
  for (const setting of settings) {
    if (!KEY.test(setting.key)) {
      throw new ConfigError('invalid_schema', `'${setting.key}' is not a key like database.host`);
    }
    if (byKey.has(setting.key)) {
      throw new ConfigError('invalid_schema', `${setting.key} is defined twice`);
    }
    if (!(TYPES as readonly string[]).includes(setting.type)) {
      throw new ConfigError('invalid_schema', `${setting.key}: there is no type '${String(setting.type)}'`);
    }
    if (setting.required === true && setting.default !== undefined) {
      throw new ConfigError('invalid_schema', `${setting.key} is required, so it cannot have a default`);
    }
    byKey.set(setting.key, setting);
  }
  return byKey;
}
