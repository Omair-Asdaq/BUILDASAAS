import { GitError } from '../errors.js';

export interface OptionSpec {
  /** Boolean options: each spelling (`-f`, `--force`) to its name. */
  readonly flags?: Readonly<Record<string, string>>;
  /** Options that take a value (`-m msg`, `--message=msg`, `-n5`): each spelling to its name. */
  readonly values?: Readonly<Record<string, string>>;
}

export interface ParsedArgs {
  readonly flags: ReadonlySet<string>;
  readonly values: ReadonlyMap<string, string>;
  readonly positionals: readonly string[];
  /** What follows `--`. */
  readonly paths: readonly string[];
  /** Whether `--` was given. */
  readonly separator: boolean;
}

/** Splits a command's arguments by its option spec; an option it does not know is an error. */
export function parseArgs(command: string, argv: readonly string[], spec: OptionSpec = {}): ParsedArgs {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const positionals: string[] = [];
  const flagNames = spec.flags ?? {};
  const valueNames = spec.values ?? {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === '--') {
      return { flags, values, positionals, paths: argv.slice(index + 1), separator: true };
    }
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const spelling = eq < 0 ? arg : arg.slice(0, eq);
    if (flagNames[spelling] !== undefined) {
      if (eq >= 0) {
        throw new GitError('invalid_args', `${command}: ${spelling} takes no value`);
      }
      flags.add(flagNames[spelling] as string);
      continue;
    }
    if (valueNames[spelling] !== undefined) {
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[index + 1];
      if (value === undefined) {
        throw new GitError('invalid_args', `${command}: ${spelling} needs a value`);
      }
      if (eq < 0) {
        index += 1;
      }
      values.set(valueNames[spelling] as string, value);
      continue;
    }
    const short = /^(-[A-Za-z])(.+)$/.exec(arg);
    if (short !== null && valueNames[short[1] as string] !== undefined) {
      values.set(valueNames[short[1] as string] as string, short[2] as string);
      continue;
    }
    throw new GitError('invalid_args', `${command}: unknown option ${spelling}`);
  }
  return { flags, values, positionals, paths: [], separator: false };
}

/** The positionals, checked against a count. */
export function expectPositionals(command: string, parsed: ParsedArgs, min: number, max: number): readonly string[] {
  if (parsed.positionals.length < min || parsed.positionals.length > max) {
    const wanted = min === max ? `${min}` : max === Number.POSITIVE_INFINITY ? `at least ${min}` : `${min} to ${max}`;
    throw new GitError('invalid_args', `${command} takes ${wanted} argument${max === 1 ? '' : 's'}`);
  }
  return parsed.positionals;
}
