import { GitError } from '../errors.js';

/** `section.key` or `section.subsection.key`: section and key fold to lower case, the subsection does not. */
export function normalizeKey(key: string): string {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  if (first <= 0 || last === key.length - 1) {
    throw new GitError('invalid_config', `'${key}' is not section.key`);
  }
  const section = key.slice(0, first).toLowerCase();
  const name = key.slice(last + 1).toLowerCase();
  if (!/^[a-z0-9-]+$/.test(section) || !/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new GitError('invalid_config', `'${key}' is not section.key`);
  }
  return first === last ? `${section}.${name}` : `${section}.${key.slice(first + 1, last)}.${name}`;
}

const TRUE = ['true', 'yes', 'on', '1'];
const FALSE = ['false', 'no', 'off', '0'];

/** Configuration in git's file format: `[section]` or `[section "sub"]` headers, `key = value` lines. */
export class Config {
  private readonly values = new Map<string, string[]>();

  static parse(text: string): Config {
    const config = new Config();
    let section: string | null = null;
    text.split(/\r?\n/).forEach((raw, index) => {
      const line = raw.replace(/(^|\s)[#;].*$/, '').trim();
      if (line === '') {
        return;
      }
      const header = /^\[([A-Za-z0-9-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\]$/.exec(line);
      if (header !== null) {
        section = header[2] === undefined ? (header[1] as string) : `${header[1]}.${(header[2] as string).replace(/\\(.)/g, '$1')}`;
        return;
      }
      if (section === null) {
        throw new GitError('invalid_config', `line ${index + 1}: a key outside any section`);
      }
      const match = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
      if (match === null) {
        throw new GitError('invalid_config', `line ${index + 1}: '${line}' is not key = value`);
      }
      let value = match[2] ?? 'true';
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1).replace(/\\(.)/g, '$1');
      }
      config.add(`${section}.${match[1]}`, value);
    });
    return config;
  }

  get(key: string): string | undefined {
    const values = this.values.get(normalizeKey(key));
    return values?.[values.length - 1];
  }

  getAll(key: string): string[] {
    return [...(this.values.get(normalizeKey(key)) ?? [])];
  }

  getBool(key: string, fallback: boolean): boolean {
    const value = this.get(key)?.toLowerCase();
    if (value === undefined) {
      return fallback;
    }
    if (TRUE.includes(value)) {
      return true;
    }
    if (FALSE.includes(value)) {
      return false;
    }
    throw new GitError('invalid_config', `${key} is not a boolean: ${value}`);
  }

  set(key: string, value: string): void {
    this.values.set(normalizeKey(key), [value]);
  }

  add(key: string, value: string): void {
    const normalized = normalizeKey(key);
    this.values.set(normalized, [...(this.values.get(normalized) ?? []), value]);
  }

  unset(key: string): boolean {
    return this.values.delete(normalizeKey(key));
  }

  /** Every value, key by key in the order keys were first set. */
  entries(): [string, string][] {
    return [...this.values].flatMap(([key, values]) => values.map((value): [string, string] => [key, value]));
  }

  /** The file text: one header per section, keys in order. */
  format(): string {
    const sections = new Map<string, [string, string][]>();
    for (const [key, value] of this.entries()) {
      const last = key.lastIndexOf('.');
      const section = key.slice(0, last);
      const list = sections.get(section) ?? [];
      list.push([key.slice(last + 1), value]);
      sections.set(section, list);
    }
    return [...sections]
      .map(([section, pairs]) => {
        const dot = section.indexOf('.');
        const header = dot < 0 ? `[${section}]` : `[${section.slice(0, dot)} "${section.slice(dot + 1).replace(/(["\\])/g, '\\$1')}"]`;
        return [header, ...pairs.map(([name, value]) => `\t${name} = ${/^\s|\s$|[#;"]/.test(value) ? `"${value.replace(/(["\\])/g, '\\$1')}"` : value}`)].join('\n');
      })
      .join('\n')
      .concat(sections.size > 0 ? '\n' : '');
  }
}
