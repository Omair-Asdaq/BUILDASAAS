import { describeConfig } from './describe.js';
import { keyFromEnv, strayVariables } from './env.js';
import { ConfigError } from './errors.js';
import { resolveAll, type Resolved } from './interpolate.js';
import { Layers, type Origin } from './layers.js';
import { mask } from './redact.js';
import { coerce, validateSchema, type Setting, type Typed } from './schema.js';
import { parseConfig } from './source.js';

export interface ConfigFile {
  readonly name: string;
  readonly text: string;
}

export interface LoadOptions {
  readonly schema: readonly Setting[];
  /** Applied in order, a later file over an earlier one. */
  readonly files?: readonly ConfigFile[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** `APP_` by default. */
  readonly envPrefix?: string;
  readonly overrides?: Readonly<Record<string, string>>;
}

/** Every value as its type; refuses the lot, naming every problem, when any is unknown, missing or invalid. */
function typedValues(
  settings: ReadonlyMap<string, Setting>,
  layers: Layers,
  resolved: ReadonlyMap<string, Resolved>,
): Map<string, Typed> {
  const problems: string[] = [];
  const values = new Map<string, Typed>();
  for (const key of [...new Set([...layers.keys(), ...settings.keys()])].sort()) {
    const setting = settings.get(key);
    const value = layers.get(key);
    if (setting === undefined) {
      problems.push(`${key} is not a setting (${value?.origin.where ?? 'nowhere'})`);
      continue;
    }
    if (value === undefined) {
      if (setting.required === true) {
        problems.push(`${key} is required`);
      }
      continue;
    }
    const coerced = coerce(resolved.get(key)?.text ?? value.raw, setting);
    if ('problem' in coerced) {
      problems.push(`${key}: ${coerced.problem} (${value.origin.where})`);
    } else {
      values.set(key, coerced.value);
    }
  }
  if (problems.length > 0) {
    throw new ConfigError('invalid_config', problems.join('; '), problems);
  }
  return values;
}

/** A loaded configuration: typed values, and where each came from. */
export class Config {
  private readonly settings: ReadonlyMap<string, Setting>;
  private readonly layers: Layers;
  private readonly resolved: ReadonlyMap<string, Resolved>;
  private readonly values: ReadonlyMap<string, Typed>;
  private readonly stray: readonly string[];

  private constructor(
    settings: ReadonlyMap<string, Setting>,
    layers: Layers,
    resolved: ReadonlyMap<string, Resolved>,
    values: ReadonlyMap<string, Typed>,
    stray: readonly string[],
  ) {
    this.settings = settings;
    this.layers = layers;
    this.resolved = resolved;
    this.values = values;
    this.stray = stray;
  }

  static load(options: LoadOptions): Config {
    const settings = validateSchema(options.schema);
    const prefix = options.envPrefix ?? 'APP_';
    const env = options.env ?? {};
    const layers = new Layers();
    for (const setting of settings.values()) {
      if (setting.default !== undefined) {
        layers.set(setting.key, setting.default, { kind: 'default', where: 'default' });
      }
    }
    for (const file of options.files ?? []) {
      for (const entry of parseConfig(file.text, file.name)) {
        layers.set(entry.key, entry.value, { kind: 'file', where: `${file.name}:${String(entry.line)}` });
      }
    }
    for (const variable of Object.keys(env).sort()) {
      const key = keyFromEnv(variable, prefix);
      const value = env[variable];
      if (key !== null && value !== undefined && settings.has(key)) {
        layers.set(key, value, { kind: 'env', where: variable });
      }
    }
    for (const [key, value] of Object.entries(options.overrides ?? {})) {
      layers.set(key, value, { kind: 'override', where: 'override' });
    }
    const resolved = resolveAll(layers, env);
    return new Config(settings, layers, resolved, typedValues(settings, layers, resolved), strayVariables(env, prefix, settings));
  }

  /** Whether the setting has a value. */
  has(key: string): boolean {
    this.setting(key);
    return this.values.has(key);
  }

  /** The setting's value as its type; undefined when it has none. */
  get(key: string): Typed | undefined {
    this.setting(key);
    return this.values.get(key);
  }

  /** The value's text, as the layer that won wrote it. */
  raw(key: string): string | undefined {
    this.setting(key);
    return this.layers.get(key)?.raw;
  }

  /** The value's text with its references replaced. */
  text(key: string): string | undefined {
    this.setting(key);
    return this.resolved.get(key)?.text;
  }

  /** The keys and `env:` variables the value refers to directly, in order, each once. */
  references(key: string): string[] {
    this.setting(key);
    return [...(this.resolved.get(key)?.references ?? [])];
  }

  /** Where the value came from. */
  origin(key: string): Origin | undefined {
    this.setting(key);
    return this.layers.get(key)?.origin;
  }

  /** Where the values it replaced came from, oldest first. */
  replaced(key: string): Origin[] {
    this.setting(key);
    return this.layers.replaced(key);
  }

  /** A secret setting, or one whose value uses a secret setting. */
  isSecret(key: string): boolean {
    if (this.setting(key).secret === true) {
      return true;
    }
    return [...(this.resolved.get(key)?.uses ?? [])].some((used) => this.settings.get(used)?.secret === true);
  }

  /** The settings with a value, sorted. */
  keys(): string[] {
    return [...this.values.keys()].sort();
  }

  /** One line per variable with the prefix that set no setting. */
  warnings(): string[] {
    return this.stray.map((variable) => `${variable} sets no setting`);
  }

  /** One line per setting with a value: `database.host = db.internal  (app.conf:3)`, secrets masked. */
  describe(): string {
    return describeConfig(
      this.keys().map((key) => {
        const text = this.text(key) ?? '';
        return {
          key,
          shown: this.isSecret(key) ? mask(text) : text,
          where: this.origin(key)?.where ?? '',
          via: this.references(key),
        };
      }),
    );
  }

  private setting(key: string): Setting {
    const setting = this.settings.get(key);
    if (setting === undefined) {
      throw new ConfigError('unknown_key', `${key} is not a setting`);
    }
    return setting;
  }
}
