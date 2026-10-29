import { PkgError } from '../errors.js';
import { SEVERITIES } from '../audit/advisories.js';
import type { Severity } from '../audit/advisories.js';
import { parseSpec } from '../registry/names.js';

export type SaveKind = 'dependencies' | 'devDependencies' | 'optionalDependencies';

export type Command =
  | { readonly name: 'install'; readonly production: boolean; readonly frozenLockfile: boolean }
  | { readonly name: 'add'; readonly specs: readonly { readonly name: string; readonly range: string | null }[]; readonly kind: SaveKind; readonly exact: boolean }
  | { readonly name: 'remove'; readonly packages: readonly string[] }
  | { readonly name: 'why'; readonly package: string }
  | { readonly name: 'outdated' }
  | { readonly name: 'audit'; readonly level: Severity | null; readonly fix: boolean }
  | { readonly name: 'ls'; readonly depth: number }
  | { readonly name: 'licenses'; readonly allow: readonly string[]; readonly deny: readonly string[] }
  | { readonly name: 'run'; readonly script: string }
  | { readonly name: 'update'; readonly packages: readonly string[]; readonly latest: boolean }
  | { readonly name: 'search'; readonly query: string }
  | { readonly name: 'verify' };

type FlagKind = 'boolean' | 'value' | 'list';

interface Schema {
  readonly flags: Readonly<Record<string, FlagKind>>;
  readonly short: Readonly<Record<string, string>>;
  readonly positionals: readonly [number, number];
}

const SCHEMAS: Readonly<Record<Command['name'], Schema>> = {
  install: { flags: { production: 'boolean', 'frozen-lockfile': 'boolean' }, short: {}, positionals: [0, 0] },
  add: { flags: { 'save-dev': 'boolean', 'save-optional': 'boolean', 'save-exact': 'boolean' }, short: { D: 'save-dev', O: 'save-optional', E: 'save-exact' }, positionals: [1, Number.POSITIVE_INFINITY] },
  remove: { flags: {}, short: {}, positionals: [1, Number.POSITIVE_INFINITY] },
  why: { flags: {}, short: {}, positionals: [1, 1] },
  outdated: { flags: {}, short: {}, positionals: [0, 0] },
  audit: { flags: { level: 'value', fix: 'boolean' }, short: {}, positionals: [0, 0] },
  ls: { flags: { depth: 'value', all: 'boolean' }, short: {}, positionals: [0, 0] },
  licenses: { flags: { allow: 'list', deny: 'list' }, short: {}, positionals: [0, 0] },
  run: { flags: {}, short: {}, positionals: [1, 1] },
  update: { flags: { latest: 'boolean' }, short: { L: 'latest' }, positionals: [0, Number.POSITIVE_INFINITY] },
  search: { flags: {}, short: {}, positionals: [1, Number.POSITIVE_INFINITY] },
  verify: { flags: {}, short: {}, positionals: [0, 0] },
};

const ALIASES: Readonly<Record<string, Command['name']>> = {
  i: 'install',
  ci: 'install',
  rm: 'remove',
  uninstall: 'remove',
  un: 'remove',
  list: 'ls',
  explain: 'why',
  'run-script': 'run',
  up: 'update',
  upgrade: 'update',
  s: 'search',
  find: 'search',
};

interface Parsed {
  readonly positionals: string[];
  readonly flags: Map<string, string[]>;
}

function tokens(command: string, schema: Schema, argv: readonly string[]): Parsed {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  const set = (name: string, value: string) => flags.set(name, [...(flags.get(name) ?? []), value]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
      const kind = schema.flags[name];
      if (kind === undefined) {
        throw new PkgError('invalid_args', `${command} has no option --${name}`);
      }
      if (kind === 'boolean') {
        if (eq >= 0 && !['true', 'false'].includes(arg.slice(eq + 1))) {
          throw new PkgError('invalid_args', `--${name} is true or false`);
        }
        set(name, eq < 0 ? 'true' : arg.slice(eq + 1));
        continue;
      }
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[index + 1];
      if (value === undefined || (eq < 0 && value.startsWith('-'))) {
        throw new PkgError('invalid_args', `--${name} needs a value`);
      }
      if (eq < 0) {
        index += 1;
      }
      for (const part of kind === 'list' ? value.split(',') : [value]) {
        set(name, part.trim());
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      for (const letter of arg.slice(1)) {
        const name = schema.short[letter];
        if (name === undefined) {
          throw new PkgError('invalid_args', `${command} has no option -${letter}`);
        }
        set(name, 'true');
      }
      continue;
    }
    positionals.push(arg);
  }
  const [min, max] = schema.positionals;
  if (positionals.length < min || positionals.length > max) {
    throw new PkgError('invalid_args', `${command} takes ${min === max ? min : `${min} or more`} argument${max === 1 ? '' : 's'}`);
  }
  return { positionals, flags };
}

function last(parsed: Parsed, name: string): string | undefined {
  const values = parsed.flags.get(name);
  return values?.[values.length - 1];
}

function on(parsed: Parsed, name: string): boolean {
  return last(parsed, name) === 'true';
}

/** The command line after the program name: the command, its arguments and options. */
export function parseArgs(argv: readonly string[]): Command {
  const [first, ...rest] = argv;
  if (first === undefined) {
    throw new PkgError('invalid_args', 'no command');
  }
  const name = (ALIASES[first] ?? first) as Command['name'];
  const schema = SCHEMAS[name];
  if (schema === undefined) {
    throw new PkgError('invalid_args', `unknown command ${first}`);
  }
  const parsed = tokens(name, schema, rest);
  switch (name) {
    case 'install':
      return { name, production: on(parsed, 'production'), frozenLockfile: on(parsed, 'frozen-lockfile') || first === 'ci' };
    case 'add': {
      if (on(parsed, 'save-dev') && on(parsed, 'save-optional')) {
        throw new PkgError('invalid_args', 'a dependency is dev or optional, not both');
      }
      const specs = parsed.positionals.map((text) => {
        const { name: pkg, range } = parseSpec(text);
        return { name: pkg, range: text.lastIndexOf('@') > 0 ? range : null };
      });
      const kind: SaveKind = on(parsed, 'save-dev') ? 'devDependencies' : on(parsed, 'save-optional') ? 'optionalDependencies' : 'dependencies';
      return { name, specs, kind, exact: on(parsed, 'save-exact') };
    }
    case 'remove':
      return { name, packages: parsed.positionals };
    case 'why':
      return { name, package: parsed.positionals[0] as string };
    case 'outdated':
      return { name };
    case 'audit': {
      const level = last(parsed, 'level');
      if (level !== undefined && !SEVERITIES.includes(level as Severity)) {
        throw new PkgError('invalid_args', `--level is one of ${SEVERITIES.join(', ')}`);
      }
      return { name, level: (level as Severity | undefined) ?? null, fix: on(parsed, 'fix') };
    }
    case 'ls': {
      const depth = last(parsed, 'depth');
      if (depth !== undefined && !/^\d+$/.test(depth)) {
        throw new PkgError('invalid_args', '--depth is a whole number');
      }
      return { name, depth: on(parsed, 'all') ? Number.POSITIVE_INFINITY : depth === undefined ? 1 : Number(depth) };
    }
    case 'licenses':
      return { name, allow: parsed.flags.get('allow') ?? [], deny: parsed.flags.get('deny') ?? [] };
    case 'run':
      return { name, script: parsed.positionals[0] as string };
    case 'update':
      return { name, packages: parsed.positionals, latest: on(parsed, 'latest') };
    case 'search':
      return { name, query: parsed.positionals.join(' ') };
    case 'verify':
      return { name };
  }
}
