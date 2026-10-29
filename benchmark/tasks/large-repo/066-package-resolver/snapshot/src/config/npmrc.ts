import { PkgError } from '../errors.js';
import { SEVERITIES } from '../audit/advisories.js';
import type { Severity } from '../audit/advisories.js';
import { scopeOf } from '../registry/names.js';

export interface Config {
  readonly registry: string;
  /** Registries for scopes: `@acme` to its URL. */
  readonly scopes: Readonly<Record<string, string>>;
  readonly saveExact: boolean;
  readonly savePrefix: '^' | '~' | '';
  readonly auditLevel: Severity;
  readonly production: boolean;
  /** Every key as written, after substitution. */
  readonly values: Readonly<Record<string, string>>;
}

export const DEFAULT_CONFIG: Config = {
  registry: 'https://registry.example.org',
  scopes: {},
  saveExact: false,
  savePrefix: '^',
  auditLevel: 'low',
  production: false,
  values: {},
};

function url(key: string, value: string): string {
  if (!/^https?:\/\/[^\s/]+/.test(value)) {
    throw new PkgError('invalid_args', `${key} must be an http(s) URL`);
  }
  return value.replace(/\/+$/, '');
}

function flag(key: string, value: string): boolean {
  if (value !== 'true' && value !== 'false') {
    throw new PkgError('invalid_args', `${key} must be true or false`);
  }
  return value === 'true';
}

/** `${NAME}` replaced from the environment; an unset variable is an error. */
function substitute(value: string, env: Readonly<Record<string, string | undefined>>): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    const found = env[name];
    if (found === undefined) {
      throw new PkgError('invalid_args', `\${${name}} is not set`);
    }
    return found;
  });
}

/** An `.npmrc`: `key=value` lines, `#` and `;` comments, quoted values, `${VAR}` from the environment. */
export function parseConfig(text: string, env: Readonly<Record<string, string | undefined>> = {}, base: Config = DEFAULT_CONFIG): Config {
  let config: Config = base;
  const values: Record<string, string> = { ...base.values };
  const scopes: Record<string, string> = { ...base.scopes };
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) {
      return;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) {
      throw new PkgError('invalid_args', `line ${index + 1} is not key=value`);
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    value = substitute(value, env);
    values[key] = value;
    const scoped = /^(@[a-z0-9][a-z0-9._-]*):registry$/.exec(key);
    if (scoped !== null) {
      scopes[scoped[1] as string] = url(key, value);
      return;
    }
    switch (key) {
      case 'registry':
        config = { ...config, registry: url(key, value) };
        break;
      case 'save-exact':
        config = { ...config, saveExact: flag(key, value) };
        break;
      case 'save-prefix':
        if (value !== '^' && value !== '~' && value !== '') {
          throw new PkgError('invalid_args', 'save-prefix is ^, ~ or empty');
        }
        config = { ...config, savePrefix: value };
        break;
      case 'audit-level':
        if (!SEVERITIES.includes(value as Severity)) {
          throw new PkgError('invalid_args', `audit-level is one of ${SEVERITIES.join(', ')}`);
        }
        config = { ...config, auditLevel: value as Severity };
        break;
      case 'production':
        config = { ...config, production: flag(key, value) };
        break;
      default:
        break;
    }
  });
  return { ...config, scopes, values };
}

/** User config, then project config: later files win key by key. */
export function loadConfigs(texts: readonly string[], env: Readonly<Record<string, string | undefined>> = {}): Config {
  return texts.reduce((config, text) => parseConfig(text, env, config), DEFAULT_CONFIG);
}

export function registryFor(config: Config, name: string): string {
  const scope = scopeOf(name);
  return (scope === null ? undefined : config.scopes[scope]) ?? config.registry;
}

/** The range `add` writes for a version: exact, or the save prefix and the version. */
export function rangeToSave(version: string, config: Config, exact = false): string {
  return exact || config.saveExact ? version : `${config.savePrefix}${version}`;
}
