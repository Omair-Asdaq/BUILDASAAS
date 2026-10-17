import { ConfigError } from './errors.js';
import { KEY } from './schema.js';

export interface Entry {
  readonly key: string;
  readonly value: string;
  readonly line: number;
}

const SECTION = /^\[([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*)\]$/;
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', '"': '"', '\\': '\\' };

function unquote(value: string, where: string): string {
  if (!value.startsWith('"')) {
    return value;
  }
  if (value.length < 2 || !value.endsWith('"')) {
    throw new ConfigError('parse_error', `${where}: the quoted value is not closed`);
  }
  let result = '';
  for (let index = 1; index < value.length - 1; index += 1) {
    const char = value[index];
    if (char !== '\\') {
      result += char;
      continue;
    }
    index += 1;
    const escaped = ESCAPES[value[index]];
    if (escaped === undefined || index >= value.length - 1) {
      throw new ConfigError('parse_error', `${where}: \\${value[index]} is not an escape`);
    }
    result += escaped;
  }
  return result;
}

/**
 * `key = value` lines, under `[section]` headers that prefix the keys below them: `[database]` then
 * `host = x` sets `database.host`. A line starting with `#` is a comment.
 */
export function parseConfig(text: string, file: string): Entry[] {
  const entries: Entry[] = [];
  const seen = new Map<string, number>();
  let section = '';
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const where = `${file}:${String(line)}`;
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      return;
    }
    const header = SECTION.exec(trimmed);
    if (header !== null) {
      section = `${header[1]}.`;
      return;
    }
    const equals = trimmed.indexOf('=');
    if (equals < 0) {
      throw new ConfigError('parse_error', `${where}: expected key = value or [section]`);
    }
    const name = trimmed.slice(0, equals).trim();
    if (!KEY.test(name)) {
      throw new ConfigError('parse_error', `${where}: '${name}' is not a key like max_connections`);
    }
    const key = `${section}${name}`;
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      throw new ConfigError('parse_error', `${where}: ${key} is already set on line ${String(earlier)}`);
    }
    seen.set(key, line);
    entries.push({ key, value: unquote(trimmed.slice(equals + 1).trim(), where), line });
  });
  return entries;
}
